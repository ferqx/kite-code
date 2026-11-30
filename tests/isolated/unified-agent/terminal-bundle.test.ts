import { expect, test } from 'bun:test';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import type { ProfileBackup, ProfileRestoreResult } from '@kite-ai/agent/maintenance';
import { ownedUserConfiguration } from '../../../apps/service/test/fixtures/user-configuration-fixture';
import { sessionTitleInstructions } from '../../../packages/agent/src/business/session-title/title';
import { privateDirectory } from '../../fixtures/test-filesystem';
import { includeTuiJourneys } from '../../fixtures/unified-agent/ci-tui-scope';
import { persistentWorktreeDirectory } from '../../fixtures/worktree-filesystem';

const repositoryRoot = resolve(import.meta.dir, '../../..');
function verifyLocalLinks(root: string) {
  let links = 0;
  const visit = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) {
        const target = realpathSync(path);
        expect(relative(root, target)).not.toMatch(/^\.\.(?:\/|$)/);
        expect(target).not.toContain(repositoryRoot);
        links++;
      } else if (stat.isDirectory()) visit(path);
    }
  };
  visit(root);
  return links;
}
async function execute(
  argv: string[],
  cwd: string,
  home: string,
  gracefulProbe?: { evidencePath: string; deadlines?: readonly [number, number, number] },
  electron = false,
) {
  const child = Bun.spawn(argv, {
    cwd,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: home,
      LANG: 'C.UTF-8',
      // The owned loopback fixture must not consult an unrelated OS SOCKS proxy.
      HTTP_PROXY: 'http://127.0.0.1:9',
      NO_PROXY: '*',
      ...(electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const termination = {
    timedOut: false,
    interruptSent: false,
    termSent: false,
    hardStopped: false,
  };
  const timers: ReturnType<typeof setTimeout>[] = [];
  const deadlines = gracefulProbe?.deadlines ?? [20000, 40000, 60000];
  const interrupt = () => {
    if (child.exitCode !== null || termination.interruptSent) return;
    termination.interruptSent = true;
    child.kill('SIGINT');
  };
  timers.push(
    setTimeout(() => {
      if (child.exitCode !== null) return;
      termination.timedOut = true;
      if (!gracefulProbe) {
        termination.hardStopped = true;
        child.kill('SIGKILL');
        return;
      }
      interrupt();
    }, deadlines[0]),
  );
  if (gracefulProbe) {
    timers.push(
      setTimeout(() => {
        if (child.exitCode !== null) return;
        termination.termSent = true;
        child.kill('SIGTERM');
      }, deadlines[1]),
    );
    timers.push(
      setTimeout(() => {
        if (child.exitCode !== null) return;
        termination.hardStopped = true;
        child.kill('SIGKILL');
      }, deadlines[2]),
    );
  }
  try {
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code, stdout, stderr, termination };
  } finally {
    if (child.exitCode === null) {
      if (gracefulProbe) interrupt();
      else child.kill('SIGKILL');
      await child.exited;
    }
    for (const timer of timers) clearTimeout(timer);
    if (gracefulProbe) {
      let facts: Record<string, unknown> = {};
      if (existsSync(gracefulProbe.evidencePath)) {
        const original = readFileSync(gracefulProbe.evidencePath, 'utf8');
        try {
          facts = JSON.parse(original);
        } catch {
          facts = { unreadableChildEvidence: original };
        }
      }
      writeFileSync(
        gracefulProbe.evidencePath,
        `${JSON.stringify(
          {
            ...facts,
            termination,
            ...(termination.hardStopped
              ? { outcome: 'outcome_unknown', cleanupConfirmed: false }
              : {}),
          },
          null,
          2,
        )}\n`,
      );
    }
  }
}

for (const responsive of [true, false])
  test.skipIf(process.platform === 'win32')(
    `owned probe timeout ${responsive ? 'allows signal cleanup and preserves original evidence' : 'retains unknown after a hard stop'}`,
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-probe-timeout-')));
      const evidencePath = join(root, 'probe-result.json');
      const script = join(root, 'probe.mjs');
      const originalRef = { executionId: 'synthetic-owned-reference' };
      writeFileSync(
        script,
        `
import {writeFileSync} from 'node:fs';
const path=${JSON.stringify(evidencePath)},originalRef=${JSON.stringify(originalRef)};
const facts={stage:'running',originalRef,closeConfirmed:false};
const save=()=>writeFileSync(path,JSON.stringify(facts));
const timer=setInterval(()=>{},100);save();
const stop=()=>{${responsive ? "facts.stage='cancelled';facts.closeConfirmed=true;save();clearInterval(timer);process.exitCode=1;" : ''}};
process.on('SIGINT',stop);process.on('SIGTERM',stop);
`,
      );
      try {
        const result = await execute([process.execPath, '--no-env-file', script], root, root, {
          evidencePath,
          deadlines: [500, 800, 1100],
        });
        expect(result.code).not.toBe(0);
        expect(result.termination.timedOut).toBe(true);
        expect(result.termination.interruptSent).toBe(true);
        expect(result.termination.hardStopped).toBe(!responsive);
        const facts = JSON.parse(readFileSync(evidencePath, 'utf8'));
        expect(facts.originalRef).toEqual(originalRef);
        expect(facts.closeConfirmed).toBe(responsive);
        if (responsive) expect(facts.stage).toBe('cancelled');
        else expect(facts).toMatchObject({ outcome: 'outcome_unknown', cleanupConfirmed: false });
      } finally {
        // This fixture has no Git repository or business process.
        rmSync(root, { recursive: true, force: true });
      }
    },
    5000,
  );

test('sealed terminal bundle remains independent after archive relocation and temporary installation', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-terminal-bundle-')));
  const home = join(root, 'home');
  privateDirectory(home);
  const userConfiguration = ownedUserConfiguration(home);
  const legacy = join(home, '.kite-code', 'unified-agent', 'default', 'config.jsonc');
  privateDirectory(join(home, '.kite-code', 'unified-agent', 'default'));
  writeFileSync(legacy, 'LEGACY_PROFILE_MUST_NOT_BE_READ', { mode: 0o600 });
  let completed = false;
  let worktreeRoot: string | undefined;
  try {
    // Build/install are production APIs; runtime children below receive neither source imports nor NODE_PATH.
    const {
      buildTerminalBundle,
      installTerminalBundle,
      installedElectronDist,
      rollbackTerminalBundle,
      uninstallTerminalBundle,
    } = await import('../../../scripts/release/terminal-bundle');
    const output = join(root, 'output');
    const { verifyTerminalBundle } = await import('../../../apps/cli/host/terminal-artifact');
    const reuse = process.env.KITE_TERMINAL_REUSE_VERIFIED_BUNDLE;
    const built = reuse
      ? verifyTerminalBundle(reuse)
      : await buildTerminalBundle({
          destination: output,
          repositoryRoot,
          bunExecutable: process.execPath,
          electronDist: installedElectronDist(repositoryRoot),
        });
    expect(built.root).toBe(reuse ? realpathSync(reuse) : output);
    expect(built.candidateId).toBeTruthy();
    const { packTerminalBundle, unpackTerminalBundle } = await import(
      '../../../scripts/release/terminal-archive'
    );
    const archive = await packTerminalBundle({
      bundleRoot: built.root,
      archivePath: join(root, 'terminal.tar.gz'),
    });
    expect(archive.candidateId).toBe(built.candidateId);
    const relocated = join(root, 'relocated');
    const unpacked = await unpackTerminalBundle({
      archivePath: archive.archivePath,
      sha256: archive.sha256,
      destination: relocated,
    });
    expect(unpacked.candidateId).toBe(built.candidateId);
    rmSync(output, { recursive: true, force: true });
    expect(existsSync(output)).toBe(false);
    verifyLocalLinks(relocated);
    const prefix = join(root, 'prefix');
    const installed = await installTerminalBundle({ bundleRoot: relocated, prefix });
    const cli = join(prefix, 'bin', 'kite'),
      tui = join(prefix, 'bin', 'kite-tui');
    for (const executable of [cli, tui]) {
      const help = await execute([executable, '--help'], home, home);
      if (help.code) console.error(executable, help.stdout, help.stderr);
      expect(help.code).toBe(0);
      expect(help.stdout).toContain('--workspace');
      const version = await execute([executable, '--version'], home, home);
      expect(version.code).toBe(0);
      expect(version.stdout).toContain('0.1.0');
    }
    const candidate = installed.releaseRoot;
    verifyLocalLinks(candidate);
    const runtime = join(candidate, built.manifest.entries.runtime);
    const electron = built.manifest.electronRuntime;
    if (process.platform !== 'win32') expect(electron).toBeDefined();
    const executeRuntime = (
      args: string[],
      cwd: string,
      gracefulProbe?: { evidencePath: string },
    ) => execute([runtime, ...args], cwd, home, gracefulProbe, Boolean(electron));
    expect((await executeRuntime(['--version'], home)).stdout.trim()).toBe(
      electron ? `v${electron.nodeVersion}` : built.manifest.bunVersion!,
    );
    for (const asset of [
      'storage/worker/main.js',
      'storage/migrations/0001-baseline.sql',
      'platform/process/shell-supervisor.js',
      'mcp/stdio-guardian.js',
      'tools/web-fetch/extractor-worker.js',
      'tools/git-worktree/worker.js',
      'tools/git-worktree/empty-bunfig.toml',
      'tools/git-worktree/manifest.json',
      'tools/git-worktree/empty-hooks',
    ])
      expect(existsSync(join(candidate, 'node_modules/@kite-ai/agent', asset))).toBe(true);
    const workspace = join(root, 'workspace');
    privateDirectory(workspace);
    // Native Worktree execution is currently qualified only on macOS. Other
    // platforms retain the archive/asset assertions above without simulated success.
    if (process.platform === 'darwin') {
      worktreeRoot = persistentWorktreeDirectory('kite-installed-worktree-');
      const worktreeSource = join(worktreeRoot, 'source');
      privateDirectory(worktreeSource);
      const gitHome = join(worktreeRoot, 'git-home');
      const emptyGit = join(worktreeRoot, 'empty-git');
      privateDirectory(gitHome);
      privateDirectory(emptyGit);
      const emptyConfig = join(gitHome, 'empty-config');
      writeFileSync(emptyConfig, '', { mode: 0o600 });
      const fixtureGit = (args: string[]) =>
        Bun.spawnSync(
          [
            '/usr/bin/git',
            '-c',
            `core.hooksPath=${emptyGit}`,
            '-c',
            'core.fsmonitor=false',
            '-c',
            'commit.gpgSign=false',
            '-c',
            'tag.gpgSign=false',
            ...args,
          ],
          {
            env: {
              PATH: '/usr/bin:/bin',
              HOME: gitHome,
              XDG_CONFIG_HOME: gitHome,
              LANG: 'C',
              GIT_CONFIG_NOSYSTEM: '1',
              GIT_CONFIG_SYSTEM: emptyConfig,
              GIT_CONFIG_GLOBAL: emptyConfig,
              GIT_TERMINAL_PROMPT: '0',
              GIT_ASKPASS: '/usr/bin/false',
              SSH_ASKPASS: '/usr/bin/false',
            },
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
          },
        );
      const gitInit = fixtureGit(['init', `--template=${emptyGit}`, '-qb', 'main', worktreeSource]);
      expect(gitInit.exitCode).toBe(0);
      writeFileSync(join(worktreeSource, 'committed.txt'), 'packaged worktree probe\n');
      for (const args of [
        ['-C', worktreeSource, 'add', 'committed.txt'],
        [
          '-C',
          worktreeSource,
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.invalid',
          'commit',
          '-qm',
          'packaged',
        ],
      ])
        expect(fixtureGit(args).exitCode).toBe(0);
      const worktreeProbe = join(home, 'worktree-probe.mjs');
      const probeEvidence = join(worktreeRoot, 'probe-result.json');
      const fromCandidate = (name: string) => JSON.stringify(join(candidate, 'node_modules', name));
      writeFileSync(
        worktreeProbe,
        `
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRuntime} from ${fromCandidate('@kite-ai/agent/index.js')};
import {openSqliteStore} from ${fromCandidate('@kite-ai/agent/sqlite.js')};
import {createShellConfiguration} from ${fromCandidate('@kite-ai/agent/permissions/shell.js')};
import {createPermissionPolicy,builtinCapability} from ${fromCandidate('@kite-ai/agent/permissions/index.js')};
import {createFixedModel} from ${fromCandidate('@kite-ai/ai/index.js')};
const base=${JSON.stringify(join(worktreeRoot, 'probe'))},workspace=${JSON.stringify(worktreeSource)};
mkdirSync(base,{mode:0o700});mkdirSync(join(base,'control'),{mode:0o700});mkdirSync(join(base,'data'),{mode:0o700});
const evidencePath=${JSON.stringify(probeEvidence)};
const facts={stage:'starting',source:workspace,target:join(base,'created'),closeConfirmed:false,cancellationRequested:null,completedActions:[],executions:[],records:[]};
const save=()=>{writeFileSync(evidencePath+'.pending',JSON.stringify(facts,null,2)+'\\n',{mode:0o600});renameSync(evidencePath+'.pending',evidencePath);};
let store,agent,closing;
async function checkpoint(stage){facts.stage=stage;if(store){facts.executions=(await store.listExecutions('s')).filter(e=>e.kind==='tool'||e.kind==='job');facts.records=await store.listExtensionRecords({extensionId:'builtin.shell',sessionId:'s',limit:20});}save();}
function close(){return closing??=(async()=>{try{if(agent){const shutdown=agent.tryBeginShutdown('cancel',{beforeResourceClose:()=>checkpoint('effects_settled')});assert.equal(shutdown.accepted,true);await shutdown.completion;}else if(store)await store.close();facts.closeConfirmed=true;save();}catch(error){facts.outcome='outcome_unknown';facts.closeError=error instanceof Error?error.message:String(error);try{await checkpoint('close_unconfirmed');}catch{save();}throw error;}})();}
const interrupt=signal=>{facts.cancellationRequested??=signal;facts.outcome='outcome_unknown';save();process.exitCode=1;if(agent)void close().catch(()=>{});};
process.on('SIGINT',()=>interrupt('SIGINT'));process.on('SIGTERM',()=>interrupt('SIGTERM'));save();
try{
const configuration=await createShellConfiguration({workspaceRoot:workspace,toolIds:['git.worktree'],worktreeHost:{async readRegisteredWorkspaceRoots(){const {storeId}=await store.getMetadata();const page=await store.listWorkspaceDirectory({expectedStoreId:storeId,limit:200});assert.equal(page.nextAfterSeq,null);const roots=[];for(const item of page.items){const current=await store.getWorkspace(item.workspace.id);assert.equal(current.rootUri,item.workspace.rootUri);roots.push(realpathSync(fileURLToPath(current.rootUri)));}return {originStoreId:page.storeId,complete:true,roots,snapshotCursor:page.snapshotCursor};}},options:{platform:process.platform,configurationId:'installed-worktree',env:{PATH:'/usr/bin:/bin',HOME:${JSON.stringify(home)}},bunExecutable:process.execPath,shellExecutable:'/bin/sh',supervisorPath:${JSON.stringify(join(candidate, 'node_modules/@kite-ai/agent/platform/process/shell-supervisor.js'))},host:{controlBase:join(base,'control'),protectedRoots:[join(base,'control'),join(base,'data')],readonlyAssets:[${JSON.stringify(candidate)}],runtimeReadOnlyRoots:[${JSON.stringify(dirname(runtime))}]}}});
assert.equal(configuration.snapshot.available,true);
store=await openSqliteStore({dataRoot:join(base,'data'),profile:'probe'});
const target=join(base,'created');
const intents=[{action:'list'},{action:'create',path:target,new_branch:'installed-branch',filesystem:'full_access'},{action:'remove',path:target,filesystem:'full_access'}];
const model=createFixedModel(intents.flatMap(input=>[[{type:'tool_call',id:input.action,name:'git_worktree',arguments:JSON.stringify(input)},{type:'finish',reason:'tool_calls',usage:{inputTokens:1,outputTokens:1}}],[{type:'finish',reason:'stop',usage:{inputTokens:1,outputTokens:1}}]]));
const permissions=createPermissionPolicy({readPolicy:()=>({mode:'full',workspaceTrust:true,revision:'installed-probe',allowed:[{kind:'model',definitionId:'fixed',definitionVersion:'1'},{kind:'tool',definitionId:'git.worktree',definitionVersion:'1'},{kind:'job',definitionId:'shell.command',definitionVersion:'1'}]}),describeCapability:async(request)=>({kind:request.kind,definitionId:request.definitionId,definitionVersion:request.definitionVersion,revision:'installed-probe',hardAllowed:true,...builtinCapability('builtin.shell',request.definitionId,request.kind,'builtin.planning',request.definitionVersion),...await configuration.describeRequest(request)})});
agent=createRuntime({store,model,modelId:'fixed',permissions,extensions:configuration.extensions,toolIds:['git.worktree']});
assert.equal(facts.cancellationRequested,null,'cancelled before admission');
 const {storeId}=await store.getMetadata();const scope={expectedStoreId:storeId,sessionId:'s',subjectId:'fixture'};
 await agent.createWorkspace({expectedStoreId:storeId,id:'w',rootUri:pathToFileURL(workspace).href,name:'packaged'});
 await agent.createSession({...scope,workspaceId:'w',commandId:'session',title:'probe'});
 for(const input of intents){
  assert.equal(facts.cancellationRequested,null,'cancelled before the next action');
  await checkpoint('before_'+input.action);
  await agent.submitCommand({...scope,commandId:input.action,request:{kind:'run.start',content:'Observe installed '+input.action}});
  await agent.waitForCommand(input.action,{timeoutMs:10000});
  const executions=await store.listExecutions('s');const tool=executions.filter(e=>e.definitionId==='git.worktree').at(-1);
  assert.equal(tool?.result?.outcome,'succeeded',JSON.stringify(executions.filter(e=>e.kind!=='model').map(e=>({id:e.id,kind:e.kind,definitionId:e.definitionId,status:e.status,result:e.result}))));
  assert.equal(tool.result.details.cwdChanged,false);
  if(input.action==='list')assert.equal(tool.result.details.worktrees[0].path,workspace);
  if(input.action==='create')assert.equal(readFileSync(join(target,'committed.txt'),'utf8'),'packaged worktree probe\\n');
  facts.completedActions.push(input.action);await checkpoint('after_'+input.action);
 }
 assert.equal(existsSync(target),false);
 assert.equal((await store.listExecutions('s')).filter(e=>e.definitionId==='shell.command').length,5);
 const git=configuration.snapshot.assets.gitWorktree.configuration.git.path;
 assert.equal(spawnSync(git,['show-ref','--verify','--quiet','refs/heads/installed-branch'],{cwd:workspace,env:${JSON.stringify({ PATH: '/usr/bin:/bin', HOME: gitHome, XDG_CONFIG_HOME: gitHome, LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: emptyConfig, GIT_CONFIG_GLOBAL: emptyConfig, GIT_TERMINAL_PROMPT: '0' })}}).status,0);
 facts.outcome='succeeded';await checkpoint('actions_completed');
 console.log('INSTALLED_WORKTREE_JOB_OK');
}catch(error){facts.failure=error instanceof Error?error.message:String(error);facts.outcome='outcome_unknown';save();throw error;}finally{await close();}
`,
      );
      const worktreeResult = await executeRuntime(
        [
          ...(!electron
            ? [
                '--no-env-file',
                `--config=${join(candidate, 'node_modules/@kite-ai/agent/tools/git-worktree/empty-bunfig.toml')}`,
              ]
            : []),
          worktreeProbe,
        ],
        workspace,
        { evidencePath: probeEvidence },
      );
      writeFileSync(join(worktreeRoot, 'probe-stdout.log'), worktreeResult.stdout);
      writeFileSync(join(worktreeRoot, 'probe-stderr.log'), worktreeResult.stderr);
      expect(worktreeResult.code, worktreeResult.stderr).toBe(0);
      expect(worktreeResult.termination).toEqual({
        timedOut: false,
        interruptSent: false,
        termSent: false,
        hardStopped: false,
      });
      expect(JSON.parse(readFileSync(probeEvidence, 'utf8'))).toMatchObject({
        outcome: 'succeeded',
        closeConfirmed: true,
        cancellationRequested: null,
        completedActions: ['list', 'create', 'remove'],
      });
      expect(worktreeResult.stdout).toContain('INSTALLED_WORKTREE_JOB_OK');
    } else {
      console.log(
        `INSTALLED_WORKTREE_NATIVE_PROBE_SKIPPED ${process.platform}: macOS qualification only`,
      );
    }
    const dataRoot = join(home, '.kite-code', 'unified-agent');
    const setup = join(home, 'setup.mjs');
    writeFileSync(
      setup,
      `import {selectProfile} from ${JSON.stringify(join(candidate, 'node_modules/@kite-ai/agent/profile.js'))};import {mkdirSync} from 'node:fs';const p=selectProfile({dataRoot:${JSON.stringify(dataRoot)},profile:'default'});mkdirSync(p.profilePath,{recursive:true,mode:0o700});console.log(JSON.stringify(p));`,
    );
    const setupResult = await executeRuntime([setup], workspace);
    expect(setupResult.code).toBe(0);
    const profile = JSON.parse(setupResult.stdout) as { profilePath: string; databasePath: string };
    let providerCalls = 0,
      titleCalls = 0;
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          messages: { role: string; content: string }[];
          tools?: unknown[];
        };
        if (
          body.messages.some(
            (message) => message.role === 'system' && message.content === sessionTitleInstructions,
          )
        ) {
          titleCalls++;
          expect(titleCalls).toBe(1);
          expect(body.tools ?? []).toEqual([]);
          expect(body.messages).toEqual([
            { role: 'system', content: sessionTitleInstructions },
            { role: 'user', content: 'sealed terminal task' },
          ]);
          const frame = (delta: unknown, finish_reason: string | null) =>
            `data: ${JSON.stringify({ id: 'bundle-title', object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
          return new Response(
            `${frame({ content: 'Bundle run' }, null)}${frame({}, 'stop')}data: [DONE]\n\n`,
            { headers: { 'content-type': 'text/event-stream' } },
          );
        }
        expect(JSON.stringify(body.messages)).toContain('sealed terminal task');
        providerCalls++;
        const frame = (delta: unknown, finish_reason: string | null) =>
          `data: ${JSON.stringify({ id: 'bundle', object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
        return new Response(
          frame({ content: 'SEALED BUNDLE MODEL BODY' }, null) +
            frame({}, 'stop') +
            'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    const socket = join(root, 'owned.sock');
    let daemonStarted = false;
    try {
      writeFileSync(
        userConfiguration.path,
        JSON.stringify({
          modelId: 'fixed',
          models: [
            {
              id: 'fixed',
              provider: 'compatible',
              model: 'fixed',
              baseURL: `${provider.url.href}v1`,
            },
          ],
        }),
        { mode: 0o600 },
      );
      const started = await execute(
        [cli, 'server', 'start', '--server', socket, '--workspace', workspace],
        workspace,
        home,
      );
      if (started.code) console.error(started.stdout, started.stderr);
      expect(started.code).toBe(0);
      daemonStarted = true;
      const identity = JSON.parse(started.stdout) as { instanceId: string; state: string };
      expect(identity.state).toBe('accepting');
      const status = await execute([cli, 'server', 'status', '--server', socket], workspace, home);
      expect(status.code).toBe(0);
      expect(JSON.parse(status.stdout).instanceId).toBe(identity.instanceId);
      const task = await execute(
        [
          cli,
          'run',
          '--server',
          socket,
          '--thread',
          'bundle-session',
          '--task',
          'sealed terminal task',
          '--workspace',
          workspace,
          '--trust-workspace',
          '--full',
        ],
        workspace,
        home,
      );
      if (task.code) console.error(task.stdout, task.stderr);
      expect(task.code).toBe(0);
      expect(task.stdout).toContain('SEALED BUNDLE MODEL BODY');
      expect(providerCalls).toBe(1);
      expect(titleCalls).toBe(1);
      const read = join(home, 'read.mjs');
      writeFileSync(
        read,
        `import {setTimeout as delay} from 'node:timers/promises';
import {openSqliteStore} from ${JSON.stringify(join(candidate, 'node_modules/@kite-ai/agent/sqlite.js'))};
const store=await openSqliteStore({dataRoot:${JSON.stringify(dataRoot)},profile:'default',mode:'readonly'});
try {
  const id='bundle-session', deadline=Date.now()+5000;
  let executions;
  // The background title publishes only after its original Run finishes.
  for (;;) {
    executions=await store.listExecutions(id);
    if(executions.some(e=>e.definitionId==='builtin.session-title/generate'&&e.status==='succeeded'))break;
    if(Date.now()>=deadline)throw Error('installed_terminal_title_unconfirmed');
    await delay(20);
  }
  const titleModel=executions.find(e=>e.kind==='model'&&e.runId===null);
  console.log(JSON.stringify({
    session:await store.getSession(id),messages:await store.listMessages(id),executions,
    titleCommand:titleModel?await store.getCommand(titleModel.originCommandId):null,
    view:await store.getView(id),sessions:await store.listSessions({limit:100}),
  }));
} finally { await store.close(); }`,
      );
      const history = await executeRuntime([read], workspace);
      expect(history.code).toBe(0);
      expect(history.stdout).toContain('SEALED BUNDLE MODEL BODY');
      const saved = JSON.parse(history.stdout) as {
        session: { id: string; title: string };
        executions: {
          id: string;
          kind: string;
          definitionId: string;
          runId: string | null;
          status: string;
          parentExecutionId: string | null;
          childSessionId: string | null;
          sessionId: string;
          originCommandId: string;
        }[];
        messages: unknown[];
        titleCommand: {
          id: string;
          kind: string;
          sessionId: string;
          request: { parentExecutionId: string };
        };
        view: { runs: { id: string; status: string }[] };
        sessions: { id: string; parentSessionId: string | null }[];
      };
      expect(saved.session.id).toBe('bundle-session');
      expect(saved.session.title).toBe('Bundle run');
      expect(saved.executions).toHaveLength(4);
      expect(saved.executions.filter((execution) => execution.kind === 'model')).toHaveLength(2);
      const titleIds = ['builtin.session-title/fallback', 'builtin.session-title/generate'];
      const titleExecutions = saved.executions.filter((execution) =>
        titleIds.includes(execution.definitionId),
      );
      expect(titleExecutions.map((execution) => execution.definitionId).sort()).toEqual(titleIds);
      expect(
        saved.executions.filter(
          (execution) => execution.kind !== 'model' && !titleIds.includes(execution.definitionId),
        ),
      ).toEqual([]);
      for (const execution of titleExecutions)
        expect(execution).toMatchObject({ kind: 'job', runId: null, status: 'succeeded' });
      const generation = titleExecutions.find(
        (execution) => execution.definitionId === 'builtin.session-title/generate',
      )!;
      const titleModels = saved.executions.filter(
        (execution) => execution.kind === 'model' && execution.runId === null,
      );
      expect(titleModels).toHaveLength(1);
      const titleModel = titleModels[0]!;
      expect(titleModel).toMatchObject({
        sessionId: 'bundle-session',
        definitionId: 'fixed',
        status: 'succeeded',
        parentExecutionId: generation.id,
        childSessionId: null,
      });
      expect(saved.titleCommand).toMatchObject({
        id: titleModel.originCommandId,
        kind: 'session.title',
        sessionId: 'bundle-session',
        request: { parentExecutionId: generation.id },
      });
      expect(saved.view.runs).toHaveLength(1);
      expect(saved.view.runs[0]!.status).toBe('completed');
      const mainModels = saved.executions.filter(
        (execution) => execution.kind === 'model' && execution.runId !== null,
      );
      expect(mainModels).toHaveLength(1);
      expect(mainModels[0]).toMatchObject({
        runId: saved.view.runs[0]!.id,
        status: 'succeeded',
        parentExecutionId: null,
        childSessionId: null,
      });
      expect(saved.executions.every((execution) => execution.childSessionId === null)).toBe(true);
      expect(saved.sessions.filter((session) => session.parentSessionId !== null)).toEqual([]);
      expect(saved.messages).toHaveLength(2);
      expect(JSON.stringify(saved.messages)).not.toContain('Bundle run');
      expect(providerCalls).toBe(1);
      expect(titleCalls).toBe(1);
      if (includeTuiJourneys) {
        const program = `import os,pty,subprocess,select,time,signal,re,fcntl,termios,struct
master,slave=pty.openpty();fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack('HHHH',24,80,0,0));p=subprocess.Popen([${JSON.stringify(tui)},'--thread','bundle-session','--workspace',${JSON.stringify(workspace)},'--server',${JSON.stringify(socket)}],env={'PATH':'/usr/bin:/bin','HOME':${JSON.stringify(home)},'LANG':'C.UTF-8','TERM':'xterm-256color'},stdin=slave,stdout=slave,stderr=slave,start_new_session=True);os.close(slave);buffer=b''
try:
 end=time.monotonic()+10
 while 'SEALED BUNDLE MODEL BODY' not in re.sub(r'\\x1b\\[[0-?]*[ -/]*[@-~]','',buffer.decode(errors='replace')):
  if time.monotonic()>end:raise RuntimeError('bundle TUI deadline '+buffer[-4000:].decode(errors='replace'))
  if select.select([master],[],[],.05)[0]:buffer+=os.read(master,65536)
 os.write(master,b'\\x11');end=time.monotonic()+5
 while p.poll() is None and time.monotonic()<end:
  if select.select([master],[],[],.05)[0]:
   try:os.read(master,65536)
   except OSError:break
 p.wait(timeout=3);assert p.returncode==0;print('BUNDLE_PTY_COMPLETE')
finally:
 if p.poll() is None:os.killpg(p.pid,signal.SIGKILL);p.wait()
 os.close(master)
`;
        const pty = await execute(['/usr/bin/python3', '-c', program], workspace, home);
        if (pty.code) console.error(pty.stdout, pty.stderr);
        expect(pty.code).toBe(0);
        expect(pty.stdout).toContain('BUNDLE_PTY_COMPLETE');
      }
      const after = await execute([cli, 'server', 'status', '--server', socket], workspace, home);
      expect(JSON.parse(after.stdout).instanceId).toBe(identity.instanceId);
      expect(providerCalls).toBe(1);
      const refusesUninstall = () => {
        let code: string | undefined;
        try {
          uninstallTerminalBundle(prefix);
        } catch (error) {
          code = (error as { code?: string }).code;
        }
        expect(code).toBe('owner_busy');
        expect(existsSync(cli)).toBe(true);
      };
      refusesUninstall();
      const upgrade = join(root, 'upgrade');
      cpSync(relocated, upgrade, { recursive: true, dereference: false, verbatimSymlinks: true });
      const manifestPath = join(upgrade, 'terminal-manifest.json');
      const upgradedManifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        productVersion: string;
      };
      upgradedManifest.productVersion = '0.1.1';
      writeFileSync(manifestPath, JSON.stringify(upgradedManifest));
      const qualifiedUpgrade = verifyTerminalBundle(upgrade);
      expect(qualifiedUpgrade.candidateId).not.toBe(built.candidateId);
      const upgraded = await installTerminalBundle({ bundleRoot: upgrade, prefix });
      expect(upgraded.previousCandidateId).toBe(built.candidateId);
      expect(readFileSync(join(prefix, 'active'), 'utf8').split('\n')[0]).toBe(
        qualifiedUpgrade.candidateId,
      );
      const upgradedStatus = await execute(
        [cli, 'server', 'status', '--server', socket],
        workspace,
        home,
      );
      expect(upgradedStatus.code).toBe(0);
      expect(JSON.parse(upgradedStatus.stdout)).toMatchObject({
        instanceId: identity.instanceId,
        runningBuildId: built.buildId,
      });
      expect(existsSync(candidate)).toBe(true);
      refusesUninstall();
      const rolledBack = rollbackTerminalBundle(prefix);
      expect(rolledBack.candidateId).toBe(built.candidateId);
      expect(rolledBack.previousCandidateId).toBe(qualifiedUpgrade.candidateId);
      expect(readFileSync(join(prefix, 'active'), 'utf8').split('\n')[0]).toBe(built.candidateId);
      const rollbackStatus = await execute(
        [cli, 'server', 'status', '--server', socket],
        workspace,
        home,
      );
      expect(JSON.parse(rollbackStatus.stdout).instanceId).toBe(identity.instanceId);
      refusesUninstall();
      expect(
        (
          await executeRuntime(
            [join(candidate, built.manifest.entries.cli), 'server', 'stop', '--server', socket],
            workspace,
          )
        ).code,
      ).toBe(0);
      daemonStarted = false;
      expect(
        JSON.parse(
          (await execute([cli, 'server', 'status', '--server', socket], workspace, home)).stdout,
        ).state,
      ).toBe('absent');
      const worker = join(candidate, 'node_modules/@kite-ai/agent/storage/worker/main.js');
      renameSync(worker, `${worker}.saved`);
      try {
        const denied = await execute(
          [cli, 'run', '--execution-status', '--workspace', workspace],
          workspace,
          home,
        );
        expect(denied.code).not.toBe(0);
        expect(denied.stderr).toContain('terminal_');
        expect(providerCalls).toBe(1);
      } finally {
        renameSync(`${worker}.saved`, worker);
      }
      const dependency = built.manifest.files.find(
        (file) =>
          file.path.startsWith('node_modules/') &&
          !file.path.startsWith('node_modules/@kite-ai/') &&
          file.path.endsWith('.js'),
      );
      expect(dependency).toBeDefined();
      const dependencyPath = join(candidate, dependency!.path),
        bytes = readFileSync(dependencyPath);
      writeFileSync(dependencyPath, Buffer.concat([bytes, Buffer.from('\n/* altered */\n')]));
      try {
        const denied = await execute(
          [cli, 'run', '--execution-status', '--workspace', workspace],
          workspace,
          home,
        );
        expect(denied.code).not.toBe(0);
        expect(denied.stderr).toContain('terminal_');
        expect(providerCalls).toBe(1);
      } finally {
        writeFileSync(dependencyPath, bytes);
      }
      if (process.platform === 'linux') {
        const readerRoot = join(home, 'engine-reader');
        const reader = await Bun.build({
          entrypoints: [
            join(repositoryRoot, 'tests/fixtures/unified-agent/terminal-bundle-store.ts'),
          ],
          target: 'node',
          packages: 'external',
          outdir: readerRoot,
          naming: 'read.mjs',
        });
        expect(reader.success).toBe(true);
        symlinkSync(join(candidate, 'node_modules'), join(readerRoot, 'node_modules'), 'dir');
        const inspect = async (mode: 'prepare' | 'cold') => {
          const value = await executeRuntime(
            [join(readerRoot, 'read.mjs'), mode, dataRoot, workspace],
            workspace,
          );
          if (value.code) console.error(value.stdout, value.stderr);
          expect(value.code).toBe(0);
          return JSON.parse(value.stdout) as {
            storeId: string;
            engine: { qualification: string; linkage: string; version: string; sourceId: string };
            workspaces: string[];
            session: { id: string; ownerGeneration: string; ownerInstanceId: string | null };
            messages: unknown[];
            executions: unknown[];
          };
        };
        const before = await inspect('prepare');
        expect(before.engine).toMatchObject({
          qualification: 'selected',
          linkage: built.manifest.sqlite.linkage,
          version: built.manifest.sqlite.version,
          sourceId: built.manifest.sqlite.sourceId,
        });
        expect(before.workspaces.filter((id) => id.startsWith('bundle-wal-'))).toHaveLength(24);
        expect(before.session.id).toBe('bundle-session');
        expect(before.executions).toHaveLength(4);
        const database = readFileSync(profile.databasePath);
        const configuration = readFileSync(join(profile.profilePath, 'config.jsonc'));
        const scope = ['--data-root', dataRoot, '--profile', 'default'];
        const backup = await execute(
          [cli, 'maintenance', 'backup', ...scope, '--destination', join(root, 'backups')],
          workspace,
          home,
        );
        if (backup.code) console.error(backup.stdout, backup.stderr);
        expect(backup.code).toBe(0);
        const selected = (JSON.parse(backup.stdout) as { backup: ProfileBackup }).backup;
        expect(selected.manifest.source.storeId).toBe(before.storeId);
        expect(selected.manifest.engine.version).toBe(before.engine.version);
        expect(selected.manifest.engine.sourceId).toBe(before.engine.sourceId);
        expect(readFileSync(profile.databasePath)).toEqual(database);
        const checked = await execute(
          [cli, 'maintenance', 'inspect', selected.directory],
          workspace,
          home,
        );
        expect(checked.code).toBe(0);
        expect(JSON.parse(checked.stdout).backup.manifest).toEqual(selected.manifest);
        expect(readFileSync(profile.databasePath)).toEqual(database);
        const restore = await execute(
          [
            cli,
            'maintenance',
            'restore',
            selected.directory,
            ...scope,
            '--expected-store',
            before.storeId,
            '--confirm-data-loss',
          ],
          workspace,
          home,
        );
        if (restore.code) console.error(restore.stdout, restore.stderr);
        expect(restore.code).toBe(0);
        const receipt = JSON.parse(restore.stdout) as ProfileRestoreResult;
        expect(receipt.outcome).toBe('restored');
        const cold = await inspect('cold');
        expect(cold.storeId).toBe(receipt.storeId);
        expect(cold.storeId).not.toBe(before.storeId);
        expect(cold.engine).toEqual(before.engine);
        expect(cold.workspaces).toEqual(before.workspaces);
        expect(cold.session).toEqual({
          ...before.session,
          ownerGeneration: (BigInt(before.session.ownerGeneration) + 1n).toString(),
          ownerInstanceId: null,
        });
        expect(cold.messages).toEqual(before.messages);
        expect(cold.executions).toEqual(before.executions);
        expect(readFileSync(join(profile.profilePath, 'config.jsonc'))).toEqual(configuration);
        const status = await execute([cli, 'maintenance', 'status', ...scope], workspace, home);
        expect(status.code).toBe(0);
        expect(JSON.parse(status.stdout).restore).toBeNull();
        expect(providerCalls).toBe(1);
        console.log(
          `TERMINAL_LINUX_SELECTED_ENGINE ${JSON.stringify({
            engine: before.engine,
            walWrites: 24,
            beforeStoreId: before.storeId,
            restoredStoreId: cold.storeId,
            originalHistoryRetained: true,
            providerCalls,
            installedMaintenance: true,
          })}`,
        );
      }
      const originalDatabase = readFileSync(profile.databasePath);
      const originalConfiguration = readFileSync(join(profile.profilePath, 'config.jsonc'));
      uninstallTerminalBundle(prefix);
      expect(existsSync(prefix)).toBe(false);
      expect(readFileSync(profile.databasePath)).toEqual(originalDatabase);
      expect(readFileSync(join(profile.profilePath, 'config.jsonc'))).toEqual(
        originalConfiguration,
      );
      expect(existsSync(relocated)).toBe(true);
      expect(providerCalls).toBe(1);
      expect(readFileSync(legacy, 'utf8')).toBe('LEGACY_PROFILE_MUST_NOT_BE_READ');
    } finally {
      if (daemonStarted)
        await execute([cli, 'server', 'stop', '--server', socket], workspace, home);
      provider.stop(true);
    }
    completed = true;
  } finally {
    if (!completed || process.env.KITE_TERMINAL_TEST_KEEP_BUNDLE === '1') {
      console.log(`OWNED_TERMINAL_TEST_ROOT ${root}`);
      if (worktreeRoot) console.log(`OWNED_WORKTREE_TEST_ROOT ${worktreeRoot}`);
    } else rmSync(root, { recursive: true, force: true });
  }
}, 180000);

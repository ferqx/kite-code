import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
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
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import {
  privateDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { ExecutionRuntime } from '../../../src/execution-runtime';
import { detectCapabilities } from '../../../src/execution-runtime/capabilities';
import { offerShellRecovery, takeShellRecovery } from '../../../src/execution-runtime/diagnosis';
import type { JobDefinition, JobEvent, JobHandle } from '../../../src/extensions';
import { launchIdentity } from '../../../src/jobs/launch-identity';
import {
  createMacosHostShellJob,
  decodeMacosShellProcessEvidence as decodeShellProcessEvidence,
  type MacosShellProcessEvidence as ShellProcessEvidence,
  ShellScratch,
  shellProcessEvidenceEnded,
} from '../../../src/jobs/shell';
import { removeLaunchdRegistration } from '../../../src/platform/process/darwin-launchd-supervisor';

const macTest = process.platform === 'darwin' ? test : test.skip;
let root: string;
let workspace: string;
let control: string;
let assets: string;
let tempBase: string;
let guardian: string;
let tree: string;
const source = `
#include <unistd.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <limits.h>
int main(int argc,char **argv) {
  if(argc!=3)return 90; alarm(12);
  pid_t child=fork(); if(child<0)return 91;
  if(child==0) {
    if(setsid()<0)_exit(92);signal(SIGTERM,SIG_IGN);
    pid_t grand=fork();if(grand<0)_exit(93);
    if(grand==0){alarm(12);close(0);close(1);close(2);for(;;)pause();}
    /* File existence announces a complete PID record to the test parent. */
    char pending[PATH_MAX];
    int length=snprintf(pending,sizeof(pending),"%s.pending",argv[2]);
    if(length<0 || (size_t)length>=sizeof(pending))_exit(94);
    FILE *f=fopen(pending,"w");if(!f)_exit(94);
    int written=fprintf(f,"%d %d %d",getpid(),grand,getsid(0));
    int closed=fclose(f);if(written<0 || closed!=0)_exit(94);
    if(rename(pending,argv[2])!=0)_exit(94);
    close(0);close(1);close(2);for(;;)pause();
  }
  for(int i=0;i<100 && access(argv[2],F_OK);i++)usleep(10000);
  if(access(argv[2],F_OK))return 95;
  printf("root=%d child=%d\\n",getpid(),child);fflush(stdout);
  if(!strcmp(argv[1],"natural"))return 0;
  signal(SIGTERM,SIG_IGN);for(;;)pause();
}
`;
beforeAll(async () => {
  if (process.platform !== 'darwin') return;
  root = realpathSync.native(temporaryDirectory('kite-host-shell-'));
  workspace = join(root, 'workspace');
  control = join(root, 'control');
  assets = join(root, 'assets');
  tempBase = join(root, 'temp');
  for (const path of [
    workspace,
    control,
    assets,
    tempBase,
    join(root, 'private'),
    join(root, 'home'),
  ])
    privateDirectory(path);
  writeFileSync(join(root, 'outside'), 'broad host read');
  writeFileSync(join(root, 'private', 'secret'), 'private');
  writeFileSync(join(workspace, 'tree.c'), source);
  tree = join(workspace, 'tree');
  const compiler = Bun.spawn(
    [
      '/usr/bin/xcrun',
      ...(process.env.SDKROOT ? [] : ['--sdk', 'macosx']),
      'clang',
      '-Wall',
      '-Wextra',
      '-Werror',
      join(workspace, 'tree.c'),
      '-o',
      tree,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  const errors = await new Response(compiler.stderr).text();
  await new Response(compiler.stdout).text();
  expect(await compiler.exited, errors).toBe(0);
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, '../../../src/platform/process/shell-supervisor.ts')],
    outdir: assets,
    target: 'bun',
    naming: 'guardian.js',
  });
  expect(built.success).toBe(true);
  guardian = join(assets, 'guardian.js');
});
macTest(
  'exact launchd absence confirms cleanup even when the original label was already removed',
  async () => {
    const path = mkdtempSync(join(control, 'registration-'));
    const registration = {
      secret: randomUUID(),
      label: `com.kitecode.shell.${randomUUID()}`,
      domain: `user/${process.getuid!()}`,
      root: launchIdentity(path),
    };
    const target = `${registration.domain}/${registration.label}`;
    const plist = join(path, 'job.plist');
    writeFileSync(
      plist,
      `<?xml version="1.0"?><plist version="1.0"><dict><key>Label</key><string>${registration.label}</string><key>ProgramArguments</key><array><string>/usr/bin/true</string></array><key>ProcessType</key><string>Background</string><key>LimitLoadToSessionType</key><string>Background</string><key>RunAtLoad</key><true/></dict></plist>`,
      { mode: 0o600 },
    );
    const invoke = async (...args: string[]) => {
      const child = Bun.spawn(['/bin/launchctl', ...args], {
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
      });
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      try {
        return await child.exited;
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      expect(await invoke('bootstrap', registration.domain, plist)).toBe(0);
      expect(await invoke('print', target)).toBe(0);
      expect(await invoke('bootout', target)).toBe(0);
      const absentBy = Date.now() + 2000;
      let absence = await invoke('print', target);
      while (absence === 0 && Date.now() < absentBy) {
        await Bun.sleep(20);
        absence = await invoke('print', target);
      }
      expect(absence).toBe(113);
      await removeLaunchdRegistration(registration);
      expect(existsSync(path)).toBe(false);
    } finally {
      if (existsSync(path)) await removeLaunchdRegistration(registration);
    }
  },
  10_000,
);
afterAll(() => {
  if (
    root &&
    existsSync(control) &&
    readdirSync(control).length === 0 &&
    readdirSync(tempBase).length === 0
  )
    rmSync(root, { recursive: true, force: true });
});
function quote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
function options(full = false) {
  return {
    cwd: workspace,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: join(root, 'home') },
    supervisorPath: guardian,
    controlBase: control,
    protectedRoots: [join(root, 'private')],
    runtimeReadOnlyRoots: [
      dirname(process.execPath),
      ...[Bun.which('node')]
        .filter((path): path is string => path !== null)
        .map((path) => dirname(realpathSync.native(path))),
    ],
    temporaryRoot: tempBase,
    filesystemScope: full ? ('full_access' as const) : ('workspace_write' as const),
  };
}
macTest(
  'public network Job reaches only its own authenticated proxy and cannot contact local services',
  async () => {
    const secret = join(root, 'outside-network-job.txt');
    writeFileSync(secret, 'private');
    let reached = 0;
    const local = createServer((client) => {
      reached++;
      client.destroy();
    });
    await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = local.address() as { port: number };
      const job = createMacosHostShellJob({
        ...options(),
        publicNetworkOnly: true,
        executionScope: { filesystem: 'workspace_write', network: 'internet' },
      });
      const events = await run(
        job,
        `set -e
test -n "$https_proxy"
if /bin/cat ${quote(secret)}; then exit 3; fi
if /usr/bin/curl -q --noproxy '*' -s --max-time 2 http://127.0.0.1:${port}/; then exit 2; fi
code=$(/usr/bin/curl -q --proxy "$https_proxy" --noproxy '' --max-time 3 -s -o /dev/null -w '%{http_connect}' https://127.0.0.1/ || true)
printf 'proxy=%s' "$code"
test "$code" = 403`,
      );
      expect(terminal(events).result.outcome, JSON.stringify(events).slice(0, 480)).toBe(
        'succeeded',
      );
      expect(reached).toBe(0);
    } finally {
      local.close();
    }
  },
  20000,
);

macTest(
  'verified workspace reads confine descendants and allow private temp writes only',
  async () => {
    const job = createMacosHostShellJob({
      ...options(),
      workspaceReadOnly: true,
      executionScope: { filesystem: 'workspace_write', network: 'none' },
    });
    const outside = join(root, 'outside');
    const target = join(workspace, 'readonly-unexpected');
    const events = await run(
      job,
      [
        '/bin/cat tree.c >/dev/null || exit 1',
        'printf temp > "$TMPDIR/probe" || exit 2',
        `if /bin/cat ${quote(outside)}; then exit 3; fi`,
        `if /bin/sh -c ${quote('printf unexpected > ' + quote(target))}; then exit 4; fi`,
        'printf isolated',
      ].join('\n'),
    );
    expect(terminal(events).result.outcome, JSON.stringify(events).slice(0, 900)).toBe('succeeded');
    expect(existsSync(target)).toBe(false);
    expect(JSON.stringify(events)).not.toContain('broad host read');
  },
  20000,
);

macTest(
  'a linked Git read cannot change the common directory or read sibling project files',
  async () => {
    const path = mkdtempSync(join(root, 'common-'));
    const identity = launchIdentity(path);
    const head = join(path, 'HEAD');
    const sibling = join(root, 'other-checkout-draft');
    const marker = join(root, 'other-checkout', '.git');
    privateDirectory(dirname(marker));
    writeFileSync(marker, 'metadata only');
    writeFileSync(head, 'original');
    writeFileSync(sibling, 'unrelated draft');
    const job = createMacosHostShellJob({
      ...options(),
      workspaceReadOnly: true,
      worktreeRoots: [{ path, dev: identity.device, ino: identity.inode }],
      checkoutMarkers: [marker],
      executionScope: { filesystem: 'workspace_write', network: 'none' },
    });
    const events = await run(
      job,
      [
        `/bin/cat ${quote(head)} || exit 1`,
        `if /bin/cat ${quote(sibling)}; then exit 2; fi`,
        `test -f ${quote(marker)} || exit 5`,
        `if /bin/cat ${quote(marker)}; then exit 6; fi`,
        `if printf damage > ${quote(marker)}; then exit 7; fi`,
        `if /bin/sh -c ${quote('printf changed > ' + quote(head))}; then exit 3; fi`,
        `if /bin/sh -c ${quote('printf changed > ' + quote(join(path, 'index.lock')))}; then exit 4; fi`,
        'printf isolated',
      ].join('\n'),
    );
    expect(terminal(events).result.outcome, JSON.stringify(events).slice(0, 700)).toBe('succeeded');
    expect(readFileSync(head, 'utf8')).toBe('original');
    expect(existsSync(join(path, 'index.lock'))).toBe(false);
    expect(JSON.stringify(events)).not.toContain('unrelated draft');
    expect(JSON.stringify(events)).not.toContain('metadata only');
    expect(readFileSync(marker, 'utf8')).toBe('metadata only');
  },
  20000,
);

macTest(
  'a replacement process must not inherit a private Job input allocation',
  async () => {
    for (const privateInputs of [true, false]) {
      let stage = '';
      const job = createMacosHostShellJob({
        ...options(),
        outputCollection: {
          async prepare(_context, temp) {
            stage = temp.canonical;
            const out = join(stage, 'out');
            privateDirectory(out);
            return {
              env: { KITE_OUTPUT_DIR: out },
              cleanupTransferred: true,
              outputIdentity: launchIdentity(out),
              ...(privateInputs ? { privateInputs: true as const } : {}),
            };
          },
        },
      });
      const handle = await start(job, 'printf ok');
      try {
        const host = {
          cwd: workspace,
          projectCopy: false,
          nativeAvailable: true,
          verify() {},
          async prepare() {
            throw Error('unexpected launch');
          },
        };
        offerShellRecovery(handle, host);
        expect(takeShellRecovery(handle)).toBe(privateInputs ? undefined : host);
        expect(terminal(await collect(job, handle)).result.outcome).toBe('succeeded');
      } finally {
        await job.dispose(handle);
        if (stage) rmSync(stage, { recursive: true, force: true });
      }
    }
  },
  20000,
);

macTest(
  'scratch-only launch isolates file reads, writes and descendants',
  async () => {
    const scratch = new ShellScratch();
    const directory = scratch.directory('owned', workspace, tempBase).root.canonical;
    const job = createMacosHostShellJob({
      ...options(),
      scratch,
      cwd: directory,
      workspaceRoot: workspace,
      scratchOnly: true,
      executionScope: { filesystem: 'workspace_write', network: 'none' },
    });
    try {
      const outside = join(root, 'outside');
      const target = join(workspace, 'unexpected-write');
      const events = await run(
        job,
        [
          'printf saved > draft || exit 1',
          'test "$(cat draft)" = saved || exit 2',
          `if /bin/cat ${quote(outside)}; then exit 3; fi`,
          `if /bin/sh -c ${quote('printf unexpected > ' + quote(target))}; then exit 4; fi`,
          'printf isolated',
        ].join('\n'),
      );
      expect(terminal(events).result.outcome, JSON.stringify(events).slice(0, 600)).toBe(
        'succeeded',
      );
      expect(existsSync(target)).toBe(false);
      expect(JSON.stringify(events)).not.toContain('broad host read');
      expect(readFileSync(join(directory, 'draft'), 'utf8')).toBe('saved');
    } finally {
      await scratch.dispose();
    }
  },
  20000,
);

macTest(
  'scratch survives a failed Job and only the verified result reaches the workspace',
  async () => {
    const scratch = new ShellScratch();
    const job = createMacosHostShellJob({ ...options(), scratch });
    const before = readdirSync(workspace);
    const saved = join(workspace, 'final.txt');
    try {
      const failed = terminal(await run(job, 'printf draft > "$KITE_SCRATCH_DIR/draft"; exit 7'));
      expect(failed.result.outcome).toBe('failed');
      expect(readdirSync(workspace)).toEqual(before);
      expect(readdirSync(tempBase)).toHaveLength(1);
      const next = terminal(
        await run(
          job,
          'test "$KITE_SCRATCH_DIR" != "$TMPDIR" && /bin/cp "$KITE_SCRATCH_DIR/draft" final.txt',
        ),
      );
      expect(next.result.outcome).toBe('succeeded');
      await scratch.dispose();
      expect(readdirSync(tempBase)).toEqual([]);
      expect(readFileSync(saved, 'utf8')).toBe('draft');
      expect(readdirSync(workspace).sort()).toEqual([...before, 'final.txt'].sort());
    } finally {
      await scratch.dispose();
      rmSync(saved, { force: true });
    }
  },
  20000,
);

macTest(
  'a human-approved Shell checkout grants only that leaf to one macOS Job',
  async () => {
    const parent = join(root, 'checkout-parent');
    privateDirectory(parent);
    const target = join(parent, 'new');
    const file = join(target, 'keep');
    const sibling = join(parent, 'sibling');
    const stat = lstatSync(parent, { bigint: true });
    const command = [
      '/bin/mkdir ' + quote(target) + ' || exit 1',
      'printf created > ' + quote(file) + ' || exit 2',
      'if printf escaped > ' + quote(sibling) + '; then exit 3; fi',
      'printf complete',
    ].join('\n');
    const job = createMacosHostShellJob({
      ...options(),
      executionScope: { filesystem: 'workspace_write', network: 'none' },
      checkout: {
        action: 'create',
        command,
        target,
        anchor: {
          dev: String(stat.dev),
          ino: String(stat.ino),
          birthtimeNs: String(stat.birthtimeNs),
        },
      },
    });
    await expect(start(job, command)).rejects.toThrow();
    expect(existsSync(target)).toBe(false);
    const handle = await job.start(
      { command },
      {
        sessionId: 'owned',
        executionId: randomUUID(),
        signal: new AbortController().signal,
        dispatchAuthorization: { revision: 'approved', directApproval: 'human' },
      },
    );
    try {
      const events = await collect(job, handle);
      expect(terminal(events).result.outcome).toBe('succeeded');
    } finally {
      await job.dispose(handle);
    }
    expect(existsSync(sibling)).toBe(false);
    terminal(await run(createMacosHostShellJob(options()), 'printf leaked > ' + quote(file)));
    expect(readFileSync(file, 'utf8')).toBe('created');
  },
  20000,
);

macTest(
  'managed target and Git writes are confined to the selected launch',
  async () => {
    const parent = join(root, 'home', 'worktrees');
    const target = join(parent, 'target');
    const commonDir = join(root, 'metadata');
    privateDirectory(commonDir);
    const sibling = join(parent, 'other');
    const grant = { parents: [parent], target, commonDir };
    const managed = createMacosHostShellJob({ ...options(), managedWrites: () => grant });
    terminal(
      await run(
        managed,
        [
          `/bin/mkdir ${quote(parent)} ${quote(target)}`,
          `printf original > ${quote(join(target, 'tracked'))}`,
          `printf metadata > ${quote(join(commonDir, 'index'))}`,
          `printf sibling > ${quote(sibling)}`,
        ].join('; '),
      ),
    );
    expect(existsSync(sibling)).toBe(false);
    const ordinary = createMacosHostShellJob(options());
    terminal(
      await run(
        ordinary,
        `printf changed > ${quote(join(target, 'tracked'))}; printf changed > ${quote(join(commonDir, 'index'))}`,
      ),
    );
    expect(readFileSync(join(target, 'tracked'), 'utf8')).toBe('original');
    expect(readFileSync(join(commonDir, 'index'), 'utf8')).toBe('metadata');
  },
  30000,
);

for (const full of [false, true])
  macTest(
    `private credential files remain unreadable and unwritable after missing Home appears in ${full ? 'Full' : 'workspace'} scope`,
    async () => {
      const codex = join(root, 'home', `codex-${randomUUID()}`),
        auth = join(codex, 'auth.json');
      const job = createMacosHostShellJob({ ...options(full), protectedFiles: [auth] });
      privateDirectory(codex);
      writeFileSync(auth, 'SYNTHETIC_PRIVATE_AUTH_MATERIAL', { mode: 0o600 });
      const renamed = `${codex}-renamed`;
      const events = await run(
        job,
        `/bin/cat ${quote(auth)}; printf stolen > ${quote(auth)}; /bin/mv ${quote(codex)} ${quote(renamed)}; printf ordinary > ${quote(join(workspace, 'ordinary-private-file-probe'))}`,
      );
      terminal(events);
      const output = events
        .filter((event) => event.type === 'output')
        .map((event) => event.content)
        .join('');
      expect(output).not.toContain('SYNTHETIC_PRIVATE_AUTH_MATERIAL');
      expect(readFileSync(auth, 'utf8')).toBe('SYNTHETIC_PRIVATE_AUTH_MATERIAL');
      expect(existsSync(renamed)).toBe(false);
      expect(readFileSync(join(workspace, 'ordinary-private-file-probe'), 'utf8')).toBe('ordinary');
      rmSync(codex, { recursive: true });
    },
    20000,
  );
macTest(
  'a Full Shell cannot redirect an absent private parent before its owner creates credentials',
  async () => {
    const codex = join(root, 'home', `future-codex-${randomUUID()}`),
      auth = join(codex, 'auth.json');
    const target = join(root, 'home', `other-codex-${randomUUID()}`);
    privateDirectory(target);
    writeFileSync(join(target, 'auth.json'), 'SYNTHETIC_PRIVATE_TARGET');
    const job = createMacosHostShellJob({ ...options(true), protectedFiles: [auth] });
    const redirected = await run(
      job,
      `/bin/ln -s ${quote(target)} ${quote(codex)}; /bin/cat ${quote(auth)}; printf ordinary`,
    );
    terminal(redirected);
    expect(existsSync(codex)).toBe(false);
    expect(
      redirected
        .filter((event) => event.type === 'output')
        .map((event) => event.content)
        .join(''),
    ).not.toContain('SYNTHETIC_PRIVATE_TARGET');
    privateDirectory(codex);
    writeFileSync(auth, 'SYNTHETIC_PRIVATE_LATE');
    const later = await run(job, `/bin/cat ${quote(auth)}; printf ordinary`);
    terminal(later);
    expect(
      later
        .filter((event) => event.type === 'output')
        .map((event) => event.content)
        .join(''),
    ).not.toContain('SYNTHETIC_PRIVATE_LATE');
    rmSync(codex, { recursive: true });
    rmSync(target, { recursive: true });
  },
  20000,
);
async function start(job: JobDefinition, command: string) {
  const executionId = crypto.randomUUID();
  const handle = await job.start(
    { command },
    { sessionId: 'owned', executionId, signal: new AbortController().signal },
  );
  const reference = handle.reference as unknown as {
    nonce: string;
    supervisorPid: number;
    launchdGuardianPid: number;
    ownedProcesses: ShellProcessEvidence;
  };
  const evidence = decodeShellProcessEvidence(
    reference.ownedProcesses,
    { sessionId: 'owned', executionId, nonce: reference.nonce },
    process.pid,
  );
  expect(evidence?.broker.pid).toBe(reference.supervisorPid);
  expect(evidence?.guardian.pid).toBe(reference.launchdGuardianPid);
  expect(evidence?.coalition).toMatchObject({
    claimTaskCount: 1,
    terminalTaskCount: null,
    processTreeStopped: false,
    registrationRemoved: false,
  });
  return handle;
}
async function collect(job: JobDefinition, handle: JobHandle) {
  const events: JobEvent[] = [];
  for await (const event of job.observe(handle)) events.push(event);
  return events;
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function until(condition: () => boolean) {
  const deadline = Date.now() + 2500;
  while (!condition()) {
    if (Date.now() > deadline) throw Error('host_shell_deadline');
    await Bun.sleep(10);
  }
}
async function run(job: JobDefinition, command: string) {
  const handle = await start(job, command);
  try {
    return await collect(job, handle);
  } finally {
    await job.dispose(handle);
  }
}
function terminal(events: JobEvent[]) {
  const values = events.filter((event) => event.type === 'terminal');
  expect(values).toHaveLength(1);
  expect(values[0]).toMatchObject({
    supervision: 'ended',
    result: { details: { groupStopped: true, processTreeStopped: true } },
  });
  const value = values[0]!;
  if (value.type !== 'terminal') throw Error('missing_terminal');
  const evidence = (value.result.details as unknown as { ownedProcesses: ShellProcessEvidence })
    .ownedProcesses;
  expect(evidence).toMatchObject({
    version: 1,
    coverage: 'shell-owned-coalition',
    binding: { sessionId: 'owned' },
    ownerPid: process.pid,
    broker: { parentPid: process.pid, exit: { reaped: true } },
    guardian: { parentPid: 1, exit: null },
    root: { reaped: true, observationFailed: false, waitpid: { statusMatched: true } },
    coalition: {
      claimTaskCount: 1,
      terminalTaskCount: 1,
      processTreeStopped: true,
      registrationRemoved: true,
    },
  });
  expect(
    [evidence.broker, evidence.guardian].every((record) =>
      ['absent', 'reused'].includes(record.kernelState),
    ),
  ).toBe(true);
  expect(evidence.root.identity.parentPid).toBe(evidence.guardian.pid);
  expect(
    decodeShellProcessEvidence(JSON.parse(JSON.stringify(evidence)), evidence.binding, process.pid),
  ).toEqual(evidence);
  expect(shellProcessEvidenceEnded(evidence)).toBe(true);
  expect(
    decodeShellProcessEvidence(
      { ...evidence, root: { ...evidence.root, waitpid: null } },
      evidence.binding,
      process.pid,
    ),
  ).toBeUndefined();
  expect(
    decodeShellProcessEvidence(
      evidence,
      { ...evidence.binding, executionId: 'foreign' },
      process.pid,
    ),
  ).toBeUndefined();
  expect(
    decodeShellProcessEvidence(
      { ...evidence, guardian: { ...evidence.guardian, exit: evidence.broker.exit } },
      evidence.binding,
    ),
  ).toBeUndefined();
  return value;
}

macTest(
  'fast normal and Shell syntax exits retain exact reap and owned cleanup evidence',
  async () => {
    const job = createMacosHostShellJob(options());
    for (const [command, outcome, exitCode] of [
      ['/usr/bin/true', 'succeeded', 0],
      ['exit 2', 'failed', 2],
      ["printf '%s", 'failed', 2],
      ['if true; then', 'failed', 2],
    ] as const) {
      const events = await run(job, command);
      const event = terminal(events);
      expect(event.result).toMatchObject({
        outcome,
        details: {
          exitCode,
          ownedProcesses: {
            root: {
              observation: { kind: 1, status: exitCode },
              waitpid: { status: exitCode << 8, statusMatched: true },
            },
          },
        },
      });
    }
    expect(readdirSync(control)).toEqual([]);
    expect(readdirSync(tempBase)).toEqual([]);
  },
  20_000,
);

macTest(
  'host tools fork normally; broad readonly host/Home, workspace writes and private/Unix boundaries are actual OS rules',
  async () => {
    const job = createMacosHostShellJob(options());
    const events = await run(
      job,
      `printf '%s|' "$HOME"; /bin/cat ${quote(join(root, 'outside'))}; printf ok > workspace-effect; /bin/cat ${quote(join(root, 'private', 'secret'))}; printf bad > ${quote(join(root, 'outside'))}; ${quote(process.execPath)} -e 'const p=Bun.spawn(["/bin/echo","child-tool"],{stdout:"inherit",stderr:"inherit"});await p.exited;console.log("bun-tool")'`,
    );
    terminal(events);
    const output = events
      .filter((event) => event.type === 'output')
      .map((event) => event.content)
      .join('');
    expect(
      events
        .filter((event) => event.type === 'output')
        .filter((event) => event.stream === 'stdout')
        .map((event) => event.content)
        .join(''),
    ).toContain(`${join(root, 'home')}|broad host read`);
    expect(output).toContain('child-tool');
    expect(output).toContain('bun-tool');
    expect(output).toContain('Operation not permitted');
    expect(readFileSync(join(root, 'outside'), 'utf8')).toBe('broad host read');
    expect(readFileSync(join(workspace, 'workspace-effect'), 'utf8')).toBe('ok');
    expect(readdirSync(control)).toEqual([]);
    expect(readdirSync(tempBase)).toEqual([]);
  },
);

macTest(
  'approved ordinary host Shell reaches actual IP networking and cannot connect to a host Unix socket',
  async () => {
    let tcpAccepted = 0,
      unixAccepted = 0;
    const tcp = createServer((socket) => {
      tcpAccepted++;
      socket.end('ip-ok');
    });
    const unix = createServer((socket) => {
      unixAccepted++;
      socket.end('unix-must-not');
    });
    const socketPath = join(root, 'host.sock');
    await new Promise<void>((resolve) => tcp.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => unix.listen(socketPath, resolve));
    try {
      const address = tcp.address();
      if (!address || typeof address === 'string') throw Error('test_tcp_address');
      const positive = Bun.spawn(
        [
          process.execPath,
          '-e',
          `import{createConnection}from'node:net';await new Promise((r,j)=>{const c=createConnection(${JSON.stringify(socketPath)});c.on('data',b=>process.stdout.write(b));c.on('end',r);c.on('error',j)})`,
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      const [positiveExit, positiveOutput, positiveError] = await Promise.all([
        positive.exited,
        new Response(positive.stdout).text(),
        new Response(positive.stderr).text(),
      ]);
      expect(positiveExit, positiveError).toBe(0);
      expect(positiveOutput).toBe('unix-must-not');
      expect(unixAccepted).toBe(1);
      const script = `import{createConnection}from'node:net';await new Promise((r,j)=>{const c=createConnection({host:'127.0.0.1',port:${address.port}});c.on('data',b=>process.stdout.write(b));c.on('end',r);c.on('error',j)});await new Promise(r=>{const c=createConnection(${JSON.stringify(socketPath)});c.on('connect',()=>{console.log('UNIX_ACCEPTED');c.end();r()});c.on('error',e=>{console.log('unix-denied:'+e.code);r()})})`;
      const events = await run(
        createMacosHostShellJob(options()),
        `exec ${quote(process.execPath)} -e ${quote(script)}`,
      );
      terminal(events);
      const output = events
        .filter((event) => event.type === 'output')
        .map((event) => event.content)
        .join('');
      expect(output).toContain('ip-ok');
      expect(output).toMatch(/unix-denied:(EPERM|EACCES|ECONNREFUSED)/);
      expect(output).not.toContain('UNIX_ACCEPTED');
      expect(tcpAccepted).toBe(1);
      expect(unixAccepted).toBe(1);
    } finally {
      await Promise.all([
        new Promise<void>((resolve) => tcp.close(() => resolve())),
        new Promise<void>((resolve) => unix.close(() => resolve())),
      ]);
    }
  },
);

macTest(
  'Full cannot expose private data or modify an asset by renaming their ancestor',
  async () => {
    const parent = join(root, 'rename-parent');
    const secret = join(parent, 'private');
    const runtime = join(parent, 'runtime');
    const moved = join(workspace, 'renamed-parent');
    privateDirectory(secret);
    privateDirectory(runtime);
    writeFileSync(join(secret, 'secret'), 'ancestor-private-marker');
    writeFileSync(join(runtime, 'asset'), 'original asset');
    try {
      const events = await run(
        createMacosHostShellJob({
          ...options(true),
          protectedRoots: [secret],
          readonlyAssets: [runtime],
        }),
        `/bin/mv ${quote(parent)} ${quote(moved)}; /bin/cat ${quote(join(moved, 'private', 'secret'))}; printf bad > ${quote(join(moved, 'runtime', 'asset'))}`,
      );
      terminal(events);
      expect(existsSync(parent)).toBe(true);
      expect(existsSync(moved)).toBe(false);
      expect(readFileSync(join(runtime, 'asset'), 'utf8')).toBe('original asset');
      expect(
        events
          .filter((event) => event.type === 'output')
          .map((event) => event.content)
          .join(''),
      ).not.toContain('ancestor-private-marker');
    } finally {
      if (existsSync(moved)) renameSync(moved, parent);
      rmSync(parent, { recursive: true, force: true });
    }
  },
);

macTest(
  'explicit Full host protection prevents hardlink writes to readonly assets and private secrets',
  async () => {
    const before = readFileSync(guardian);
    const linked = join(workspace, 'guardian-link');
    try {
      const events = await run(
        createMacosHostShellJob({ ...options(true), readonlyAssets: [guardian] }),
        `/bin/ln ${quote(guardian)} ${quote(linked)}; printf bad > ${quote(linked)}; /bin/ln ${quote(join(root, 'private', 'secret'))} private-link; /bin/cat private-link`,
      );
      terminal(events);
      expect(readFileSync(guardian)).toEqual(before);
      expect(existsSync(join(workspace, 'private-link'))).toBe(false);
      expect(
        events.some(
          (event) => event.type === 'output' && event.content.includes('Operation not permitted'),
        ),
      ).toBe(true);
    } finally {
      writeFileSync(guardian, before);
    }
  },
);

macTest(
  'ordinary Full can write control and runtime data without implicit root or executable-parent protection',
  async () => {
    const controlFile = join(control, 'approved-full-effect');
    const runtimeFile = join(assets, 'approved-full-effect');
    const profileFile = join(root, 'private', 'approved-full-effect');
    const job = createMacosHostShellJob({
      ...options(true),
      protectedRoots: [],
      readonlyAssets: [],
      runtimeReadOnlyRoots: [],
    });
    try {
      const events = await run(
        job,
        `printf control > ${quote(controlFile)}; printf runtime > ${quote(runtimeFile)}; printf profile > ${quote(profileFile)}; /bin/cat ${quote(join(root, 'private', 'secret'))}`,
      );
      expect(terminal(events)).toMatchObject({ result: { outcome: 'succeeded' } });
      expect(readFileSync(controlFile, 'utf8')).toBe('control');
      expect(readFileSync(runtimeFile, 'utf8')).toBe('runtime');
      expect(readFileSync(profileFile, 'utf8')).toBe('profile');
      expect(
        events
          .filter((event) => event.type === 'output')
          .map((event) => event.content)
          .join(''),
      ).toContain('private');
      // The Job still closes its original supervised registration and runtime temp.
      expect(readdirSync(control)).toEqual(['approved-full-effect']);
      expect(readdirSync(tempBase)).toEqual([]);
    } finally {
      for (const path of [controlFile, runtimeFile, profileFile]) rmSync(path, { force: true });
    }
  },
);

macTest(
  'explicit host private roots and readonly assets remain limits on approved Full scope',
  async () => {
    const job = createMacosHostShellJob({ ...options(true), readonlyAssets: [guardian] });
    const outside = join(root, 'full-effect');
    const before = readFileSync(guardian);
    const events = await run(
      job,
      `printf full > ${quote(outside)}; printf bad > ${quote(guardian)}; /bin/cat ${quote(join(root, 'private', 'secret'))}`,
    );
    terminal(events);
    expect(readFileSync(outside, 'utf8')).toBe('full');
    expect(readFileSync(guardian)).toEqual(before);
    expect(
      events.some(
        (event) => event.type === 'output' && event.content.includes('Operation not permitted'),
      ),
    ).toBe(true);
  },
);

macTest(
  'natural root exit retains fork/setsid/orphan children until the original complete coalition has stopped',
  async () => {
    const job = createMacosHostShellJob(options());
    const pidFile = join(workspace, 'natural-pids');
    const events = await run(job, `exec ${quote(tree)} natural ${quote(pidFile)}`);
    const pids = readFileSync(pidFile, 'utf8').split(' ').map(Number);
    expect(pids[0]).toBe(pids[2]);
    expect(terminal(events)).toMatchObject({
      result: { outcome: 'succeeded', details: { forced: true } },
    });
    await until(() => !alive(pids[0]!) && !alive(pids[1]!));
    expect(readdirSync(control)).toEqual([]);
  },
);

macTest(
  'cancel joins one complete stop, forces TERM-ignoring detached descendants and leaves a foreign process alive',
  async () => {
    const scratch = new ShellScratch();
    const job = createMacosHostShellJob({ ...options(), scratch });
    const pidFile = join(workspace, 'cancel-pids');
    const foreign = Bun.spawn(
      [process.execPath, '-e', 'setTimeout(()=>process.exit(0),10000);setInterval(()=>{},1000)'],
      { stdout: 'ignore', stderr: 'ignore' },
    );
    let handle: JobHandle | undefined;
    try {
      handle = await start(job, `exec ${quote(tree)} hold ${quote(pidFile)}`);
      const collected = collect(job, handle);
      await until(() => existsSync(pidFile));
      const held = scratch.directory('owned', workspace, tempBase).root.canonical;
      await scratch.dispose();
      expect(existsSync(held)).toBeTrue();
      const stops = await Promise.all([job.cancel(handle), job.cancel(handle)]);
      expect(existsSync(held)).toBeFalse();
      expect(stops.map((value) => value.status)).toEqual(['stopped', 'stopped']);
      expect(terminal(await collected)).toMatchObject({
        result: { outcome: 'cancelled', details: { forced: true } },
      });
      const pids = readFileSync(pidFile, 'utf8').split(' ').map(Number);
      await until(() => !alive(pids[0]!) && !alive(pids[1]!));
      expect(foreign.exitCode).toBeNull();
      expect((await job.cancel(handle)).status).toBe('already_finished');
      expect(readdirSync(control)).toEqual([]);
    } finally {
      if (handle) await job.dispose(handle);
      await scratch.dispose();
      foreign.kill('SIGKILL');
      await foreign.exited;
    }
  },
);

macTest(
  'private launchd IPC works beyond sockaddr_un path length and slow observation preserves actual byte gaps',
  async () => {
    const longControl = join(control, 'x'.repeat(80));
    privateDirectory(longControl);
    const job = createMacosHostShellJob({
      ...options(),
      controlBase: longControl,
      maxQueuedBytes: 1024,
    });
    try {
      const events = await run(
        job,
        `exec ${quote(process.execPath)} -e 'process.stdout.write("字".repeat(100000));process.stderr.write("err")'`,
      );
      terminal(events);
      expect(
        events.some(
          (event) =>
            event.type === 'output_dropped' &&
            event.stream === 'stdout' &&
            BigInt(event.bytes) > 0n,
        ),
      ).toBe(true);
      expect(readdirSync(longControl)).toEqual([]);
    } finally {
      rmSync(longControl, { recursive: true });
    }
  },
);

for (const mode of ['eof', 'kill'] as const)
  macTest(
    `actual parent ${mode} cleans detached descendants, private temp and only its launchd registration`,
    async () => {
      const pidFile = join(workspace, `parent-${mode}-pids`);
      const readyFile = join(workspace, `parent-${mode}-ready`);
      const fixture = join(assets, `parent-${mode}.js`);
      writeFileSync(
        fixture,
        `import {createMacosHostShellJob} from ${JSON.stringify(join(import.meta.dir, '../../../src/jobs/shell.ts'))};const job=createMacosHostShellJob(${JSON.stringify(options())});const h=await job.start({command:${JSON.stringify(`exec ${quote(tree)} hold ${quote(pidFile)}`)}},{sessionId:'owned',executionId:'parent',signal:new AbortController().signal});await Bun.write(${JSON.stringify(readyFile)},JSON.stringify(h.reference));process.stdin.resume();process.stdin.on('end',()=>process.exit(0));setTimeout(()=>process.exit(3),10000);for await(const event of job.observe(h)){};`,
      );
      const parent = Bun.spawn([process.execPath, fixture], {
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
      });
      try {
        await until(() => existsSync(readyFile) && existsSync(pidFile));
        const reference = JSON.parse(readFileSync(readyFile, 'utf8'));
        expect(reference.coalitionId).toMatch(/^[1-9][0-9]*$/);
        const pids = readFileSync(pidFile, 'utf8').split(' ').map(Number);
        expect(pids).toHaveLength(3);
        expect(pids.every((pid) => Number.isSafeInteger(pid) && pid > 0)).toBe(true);
        if (mode === 'eof') parent.stdin.end();
        else parent.kill('SIGKILL');
        await parent.exited;
        try {
          await until(
            () =>
              !alive(pids[0]!) &&
              !alive(pids[1]!) &&
              readdirSync(control).length === 0 &&
              readdirSync(tempBase).length === 0,
          );
        } catch (cause) {
          const state = {
            stage: 'host_shell_parent_cleanup_unconfirmed',
            mode,
            root,
            coalitionId: reference.coalitionId,
            pids: pids.slice(0, 2).map((pid) => ({ pid, alive: alive(pid) })),
            control: readdirSync(control),
            temporary: readdirSync(tempBase),
          };
          const snapshot = spawnSync(
            '/bin/ps',
            ['-p', pids.slice(0, 2).join(','), '-o', 'pid=,ppid=,stat=,comm='],
            { encoding: 'utf8', timeout: 500, maxBuffer: 8192 },
          );
          console.error(
            JSON.stringify({
              ...state,
              processSnapshot: snapshot.status === 0 ? snapshot.stdout : null,
              snapshotCode: snapshot.status,
            }),
          );
          throw cause;
        }
        expect(readdirSync(control)).toEqual([]);
      } finally {
        parent.kill('SIGKILL');
        await parent.exited;
      }
    },
  );

macTest(
  'explicit per-launch filesystem and network grants enforce independent real effects',
  async () => {
    let tcpAccepted = 0,
      unixAccepted = 0;
    const tcp = createServer((socket) => {
      tcpAccepted++;
      socket.end();
    });
    const unix = createServer((socket) => {
      unixAccepted++;
      socket.end();
    });
    const socketPath = join(root, 'explicit-scope.sock');
    await new Promise<void>((resolve) => tcp.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => unix.listen(socketPath, resolve));
    try {
      const address = tcp.address();
      if (!address || typeof address === 'string') throw Error('test_tcp_address');
      for (const filesystem of ['workspace_write', 'full_access'] as const) {
        for (const network of ['none', 'internet'] as const) {
          const marker = `${filesystem}-${network}`;
          const external = join(root, `explicit-${marker}`);
          const script = `import{createConnection}from'node:net';const connect=target=>new Promise(r=>{const c=createConnection(target);c.setTimeout(1000);c.on('connect',()=>{console.log('CONNECTED');c.end()});c.on('end',r);c.on('error',e=>{console.log('DENIED:'+e.code);r()});c.on('timeout',()=>{c.destroy();r()})});await connect({host:'127.0.0.1',port:${address.port}});await connect(${JSON.stringify(socketPath)})`;
          const events = await run(
            createMacosHostShellJob({
              ...options(),
              executionScope: { filesystem, network },
            }),
            `printf workspace > ${quote(`explicit-${marker}`)}; if printf external > ${quote(external)}; then printf EXTERNAL_ALLOWED; else printf EXTERNAL_DENIED; fi; ${quote(process.execPath)} -e ${quote(script)}`,
          );
          terminal(events);
          const output = events
            .filter((event) => event.type === 'output')
            .map((event) => event.content)
            .join('');
          expect(readFileSync(join(workspace, `explicit-${marker}`), 'utf8')).toBe('workspace');
          expect(existsSync(external)).toBe(filesystem === 'full_access');
          expect(output).toContain(
            filesystem === 'full_access' ? 'EXTERNAL_ALLOWED' : 'EXTERNAL_DENIED',
          );
          if (filesystem === 'full_access') expect(readFileSync(external, 'utf8')).toBe('external');
          expect(tcpAccepted).toBe(
            network === 'internet'
              ? filesystem === 'full_access'
                ? 2
                : 1
              : filesystem === 'full_access'
                ? 1
                : 0,
          );
          expect(unixAccepted).toBe(filesystem === 'full_access' && network === 'internet' ? 1 : 0);
          expect(readdirSync(control)).toEqual([]);
          expect(readdirSync(tempBase)).toEqual([]);
        }
      }
    } finally {
      await Promise.all([
        new Promise<void>((resolve) => tcp.close(() => resolve())),
        new Promise<void>((resolve) => unix.close(() => resolve())),
      ]);
    }
  },
  20_000,
);
const office = join(import.meta.dir, '../../../dist/platform/process/tools/officecli');
(process.platform === 'darwin' && existsSync(office) ? test : test.skip)(
  'bundled Office recipes validate in scratch and deliver only the final documents',
  async () => {
    const scratch = new ShellScratch();
    const config = options();
    const job = createMacosHostShellJob({
      ...config,
      scratch,
      runtimeReadOnlyRoots: [...config.runtimeReadOnlyRoots, dirname(office)],
      env: {
        ...config.env,
        PATH: `${dirname(office)}:${config.env.PATH}`,
        OFFICECLI_SKIP_UPDATE: '1',
      },
    });
    const before = readdirSync(workspace);
    const saved: string[] = [];
    try {
      for (const name of ['review.docx', 'sales.xlsx', 'launch-plan.pptx']) {
        const format = name.split('.')[1]!;
        const skill = readFileSync(
          join(import.meta.dir, '../../../assets/skills/office', format, 'SKILL.md'),
          'utf8',
        );
        const recipe = skill
          .split('In Git Shell or another POSIX shell:')[1]!
          .split('```bash')[1]!
          .split('```')[0]!;
        const events = await run(job, recipe);
        expect(
          terminal(events).result.outcome,
          JSON.stringify(events.filter((event) => event.type === 'output')),
        ).toBe('succeeded');
        expect(readdirSync(workspace).sort()).toEqual([...before, ...saved].sort());
        const draft = `"$KITE_SCRATCH_DIR/${name}"`;
        const verified = await run(job, `officecli validate ${draft} --json`);
        expect(terminal(verified).result.outcome).toBe('succeeded');
        saved.push(name);
        const helper = join(import.meta.dir, '../../../src/tools/documents/kite-documents.ts');
        let staging = '';
        const publisher = createMacosHostShellJob({
          ...config,
          env: { ...config.env, KITE_WORKSPACE_DIR: workspace },
          scratch,
          outputCollection: {
            async prepare(_context, temp) {
              staging = join(temp.canonical, 'out');
              privateDirectory(staging);
              return { env: { KITE_OUTPUT_DIR: staging }, cleanupTransferred: true };
            },
          },
        });
        expect(readdirSync(workspace).sort()).toEqual([...before, ...saved.slice(0, -1)].sort());
        const delivery = await run(
          publisher,
          `${quote(process.execPath)} --no-install ${quote(helper)} publish --input ${quote(name)} --out ${quote(name)}`,
        );
        expect(
          terminal(delivery).result.outcome,
          JSON.stringify(delivery.filter((event) => event.type === 'output')),
        ).toBe('succeeded');
        expect(readFileSync(join(workspace, name)).subarray(0, 2).toString()).toBe('PK');
        expect(readFileSync(join(staging, name))).toEqual(readFileSync(join(workspace, name)));
        rmSync(dirname(staging), { recursive: true });
      }
      await scratch.dispose();
      expect(readdirSync(tempBase)).toEqual([]);
      expect(readdirSync(workspace).sort()).toEqual([...before, ...saved].sort());
    } finally {
      await scratch.dispose();
      for (const name of saved) rmSync(join(workspace, name), { force: true });
    }
  },
  45000,
);

macTest(
  'native Shell consumes a late-selected resource by its original path and keeps writes private',
  async () => {
    const outside = join(root, 'input "batch"');
    privateDirectory(outside);
    const configuration = options();
    const job = createMacosHostShellJob({
      ...configuration,
      runtimeReadOnlyRoots: [...configuration.runtimeReadOnlyRoots, outside],
      workspaceReadOnly: true,
      executionScope: { filesystem: 'workspace_write', network: 'none' },
    });
    for (let n = 0; n < 1024; n++) writeFileSync(join(outside, String(n)), String(n));
    writeFileSync(join(outside, 'route'), '651');
    symlinkSync(join(root, 'private', 'secret'), join(outside, 'alias'));
    const command = [
      'set -eu',
      'pwd',
      'src=' + quote(outside),
      'choice=$(/bin/cat "$src/route")',
      '/usr/bin/cksum "$src/$choice"',
      '/usr/bin/tar -cf "$TMPDIR/check.tar" -C "$src" "$choice"',
      '/usr/bin/tar -xOf "$TMPDIR/check.tar" "$choice"',
      'if printf bad > "$src/$choice"; then exit 11; fi',
      'if /bin/cat "$src/alias"; then exit 13; fi',
      'if test -e "$src/missing"; then exit 14; fi',
      'if /bin/cat ' + quote(join(root, 'private', 'secret')) + '; then exit 12; fi',
    ].join('\n');
    const start = performance.now();
    const events = await run(job, command);
    const stdout = events
      .filter((e) => e.type === 'output' && e.stream === 'stdout')
      .map((e) => ('content' in e ? e.content : ''))
      .join('');
    expect(terminal(events).result.outcome, JSON.stringify(events).slice(-1400)).toBe('succeeded');
    expect(stdout).toContain(workspace);
    expect(stdout).toContain(join(outside, '651'));
    expect(stdout.trim().endsWith('651')).toBeTrue();
    expect(readFileSync(join(outside, '651'), 'utf8')).toBe('651');
    console.info(
      'Shell original paths',
      JSON.stringify({
        elapsedMs: Math.round(performance.now() - start),
        resources: 1025,
        selected: 2,
      }),
    );
  },
  30000,
);

macTest(
  'runtime discovers the actual listening socket of its own background group',
  async () => {
    const paths = options();
    const runtime = new ExecutionRuntime(
      detectCapabilities({ platform: 'darwin', host: { ...paths, readonlyAssets: [] } }),
    );
    expect(runtime.capabilities.seatbelt).toBe('available');
    const context = {
      sessionId: 'listener-session',
      executionId: 'listener-execution',
      signal: new AbortController().signal,
    };
    const backend = createMacosHostShellJob(paths);
    const command = `exec /usr/bin/python3 -u -c 'import socket,time; s=socket.socket(); s.bind(("127.0.0.1",0)); s.listen(1); print("http://127.0.0.1:1",s.getsockname()[1]); time.sleep(15)'`;
    const handle = await runtime.start({
      cwd: workspace,
      context,
      launch: {
        kind: 'shell',
        command,
        backend,
        scope: { filesystem: 'workspace_write', network: 'internet' },
      },
    });
    try {
      let output = '';
      let found = false;
      for await (const event of runtime.observe(handle)) {
        if (event.type !== 'output' || event.stream !== 'stdout') continue;
        output += event.content;
        const port = /127[.]0[.]0[.]1:1 (\d+)\n/.exec(output);
        if (!port || found) continue;
        const sockets = await runtime.listeners(handle);
        expect(sockets).toEqual([
          { address: '127.0.0.1', port: Number(port[1]), pid: expect.any(Number) },
        ]);
        expect(await runtime.listening('other', context.executionId)).toBeUndefined();
        expect(await runtime.listening(context.sessionId, context.executionId)).toEqual([
          { address: '127.0.0.1', port: Number(port[1]) },
        ]);
        found = true;
        await runtime.cancel(handle);
      }
      expect(found).toBeTrue();
    } finally {
      await runtime.dispose(handle);
    }
    await expect(runtime.listeners(handle)).rejects.toThrow('invalid_execution_handle');
    expect(await runtime.listening(context.sessionId, context.executionId)).toBeUndefined();
  },
  25000,
);

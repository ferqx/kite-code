import { Database } from 'bun:sqlite';
import { expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fixture, nativeTest, until } from './shell-configuration.fixture';

const approve = {
  risk: 'high',
  authorization: 'high',
  scopeMatch: 'matched',
  prohibited: false,
  recovery: 'safe_to_repeat',
  reason: 'Isolated validation is repeatable.',
  recommendation: 'Inspect the result.',
};
const prelude = `import os,socket,subprocess,tempfile
print('first-or-second',flush=True)
`;
const listen = `with socket.socket() as s:
 try:
  s.bind(('127.0.0.1',0))
  s.listen(1)
 except PermissionError:
  print('listen EPERM 127.0.0.1 local-only-private-diagnostic',flush=True)
  raise
print('listening')`;
const sessionProbe = `import ctypes
security = ctypes.CDLL('/System/Library/Frameworks/Security.framework/Security')
session, flags = ctypes.c_uint32(), ctypes.c_uint32()
assert security.SessionGetInfo(-1,ctypes.byref(session),ctypes.byref(flags)) == 0
print('login-session=' + str(bool(flags.value & 16)),flush=True)
`;
const nested = `subprocess.run(['/usr/bin/sandbox-exec','-p','(version 1)(allow default)(deny network*)','/usr/bin/true'],check=True)
print('sandbox-applied')
${sessionProbe}`;
const temporary = `name=os.path.join(os.environ['TMPDIR'],'worker')
with open(name,'w') as f: f.write('#!/bin/sh\\nexit 0\\n')
os.chmod(name,0o700)
subprocess.run([name],check=True)
print('ran-helper')`;
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function confirmRecovery(f: Fixture, recovery: string) {
  const card = await f.approve('shell.command', 'confirm-recovery');
  expect(card.id).toStartWith('shell-recovery-');
  expect(card.request).toMatchObject({
    policy: { reason: 'shell_recovery', recovery },
    options: [{ kind: 'once', optionId: 'once' }],
  });
}
async function state(f: Fixture) {
  const jobs = await until(async () => {
    const all = (await f.store.listExecutions('s')).filter(
      (j) => j.definitionId === 'shell.command',
    );
    return all.length &&
      all.every((j) => ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(j.status))
      ? all
      : undefined;
  });
  const db = new Database(f.profile.databasePath, { readonly: true });
  try {
    const rows = db
      .query(
        'select execution_id,state,original_result_json,reference_json,request_json,review_json from shell_recovery',
      )
      .all() as {
      execution_id: string;
      state: string;
      original_result_json: string;
      reference_json: string | null;
      request_json: string;
      review_json: string;
    }[];
    return {
      jobs,
      rows,
      output: jobs[0]
        ? (
            await f.store.listExecutionOutput({ executionId: jobs[0].id, afterSeq: '0', limit: 32 })
          ).items
            .map((i) => i.content)
            .join('')
        : '',
    };
  } finally {
    db.close();
  }
}
for (const [name, program, expected] of [
  ['local listener', listen, { kind: 'seatbelt', network: 'local_ip', executableTemp: false }],
  ['temporary helper', temporary, { kind: 'seatbelt', network: 'none', executableTemp: true }],
  ['nested Seatbelt', nested, { kind: 'native', network: 'internet', filesystem: 'full_access' }],
] as const)
  nativeTest(
    `recover one stopped Auto process: ${name}`,
    async () => {
      const f = await fixture({
        mode: 'auto',
        persistentPermissions: true,
        hostBoundary: true,
        commands: ['/usr/bin/python3 probe.py'],
        review: async () => JSON.stringify(approve),
      });
      try {
        writeFileSync(join(f.workspace, 'probe.py'), prelude + program);
        await f.submit();
        if (expected.network !== 'none')
          await confirmRecovery(f, expected.kind === 'native' ? 'native_retry' : 'local_ip_retry');
        await f.done();
        const { jobs, rows, output } = await state(f);
        expect(jobs.length).toBe(1);
        const original = jobs[0]!;
        expect(original.status).toBe('succeeded');
        expect(original.result).toMatchObject({
          details: {
            sandboxRecovery: { state: 'repeated', firstExitCode: 1, requested: expected },
          },
        });
        expect(original.result).not.toHaveProperty('details.sandboxRecovery.reason');
        expect(rows).toHaveLength(1);
        const record = rows[0]!;
        expect(record.execution_id).toBe(original.id);
        expect(record.state).toBe('started');
        expect(JSON.parse(record.original_result_json)).toMatchObject({
          outcome: 'failed',
          details: { processTreeStopped: true },
        });
        expect(original.reference).toMatchObject({
          confinement: { backend: 'macos-seatbelt', network: 'none' },
        });
        expect(JSON.parse(record.reference_json!)).toMatchObject({
          confinement: { recoveryGrant: expected },
        });
        const grant = JSON.parse(record.reference_json!).confinement.recoveryGrant;
        if (expected.kind === 'native') {
          const hostSession = execFileSync('/usr/bin/python3', ['-c', sessionProbe], {
            encoding: 'utf8',
          }).trim();
          expect(output).toContain(hostSession);
          expect(grant.macosSession).toBe(
            hostSession === 'login-session=True' ? 'current_user_login' : undefined,
          );
        } else expect(grant).not.toHaveProperty('macosSession');
        expect(f.a.reviews[0]).toMatchObject({ recovery: { proposedLaunch: grant } });
        expect(f.a.reviews).toHaveLength(1);
        expect(f.a.reviews[0]).toMatchObject({
          purpose: 'dangerous_shell',
          command: '/usr/bin/python3 probe.py',
          scope: expected,
        });
        expect(f.a.reviews[0]).toMatchObject({
          recovery: {
            initialProcess: {
              backend: 'macos-seatbelt',
              network: 'none',
              processTreeStopped: true,
            },
            priorNativeLaunchesForThisJob: 0,
            proposedLaunch: expected,
          },
        });
        expect(JSON.stringify(f.a.reviews)).not.toContain('local-only-private-diagnostic');
        expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(
          expected.network === 'none' ? 0 : 1,
        );

        expect(output.match(/first-or-second/g)).toHaveLength(2);
        expect(JSON.parse(record.reference_json!)).toMatchObject({
          confinement: {
            backend: expected.kind === 'native' ? 'macos-user-process' : 'macos-seatbelt',
            network: expected.network === 'none' ? 'none' : 'internet',
          },
        });
        expect(feedback(f)).toContain('One independently approved repeat');
      } finally {
        await f.close();
      }
    },
    20000,
  );

const options = {
  mode: 'auto' as const,
  persistentPermissions: true,
  hostBoundary: true,
  command: '/usr/bin/python3 probe.py',
};
function feedback(f: Fixture) {
  return f.a.requests
    .flatMap((r) => r.messages as { role: string; content: string }[])
    .filter((m) => m.role === 'tool')
    .map((m) => m.content)
    .join(' ');
}
for (const [label, program, mode] of [
  ['success with diagnostic', "print('listen EPERM')", 'auto'],
  ['ordinary failure', "raise Exception('EACCES: config')", 'auto'],
  ['port in use', "raise Exception('listen EADDRINUSE: 127.0.0.1:80')", 'auto'],
  ['different mode', "raise Exception('listen EPERM')", 'full'],
  ['temporary write error', "raise Exception('open EPERM '+os.environ['TMPDIR']+'/foo')", 'auto'],
  ['partial output', `with open('log.txt','a') as f: f.write('keep')\n${listen}`, 'auto'],
] as const)
  nativeTest(
    `no runtime approval for ${label}`,
    async () => {
      const f = await fixture({
        ...options,
        mode,
        commands: [options.command],
        review: async () => JSON.stringify(approve),
      });
      try {
        writeFileSync(join(f.workspace, 'probe.py'), prelude + program);
        await f.submit();
        await f.done();
        const { jobs, rows, output } = await state(f);
        expect(jobs).toHaveLength(1);
        expect(jobs[0]!.status).toBe(label === 'success with diagnostic' ? 'succeeded' : 'failed');
        expect(f.a.reviews).toHaveLength(0);
        expect(rows).toHaveLength(0);
        expect(output.match(/first-or-second/g)).toHaveLength(1);
        if (label === 'partial output') {
          expect(feedback(f)).not.toContain('already produced files');
          expect(jobs[0]?.result).toMatchObject({
            details: {
              sandboxRecovery: { state: 'not_repeated', reason: 'shell_review_target_changed' },
            },
          });
          expect(readFileSync(join(f.workspace, 'log.txt'), 'utf8')).toBe('keep');
        }
      } finally {
        await f.close();
      }
    },
    20000,
  );

for (const [label, answer] of [
  [
    'repeat unsafe',
    {
      ...approve,
      recovery: 'unsafe_to_repeat',
      reason: 'Previous effects may be duplicated.',
      recommendation: 'Check saved effects.',
    },
  ],
  ['unnecessary scope', { ...approve, recovery: 'scope_unnecessary' }],
  ['not authorized', { ...approve, risk: 'low', authorization: 'none' }],
  ['explicit prohibition', { ...approve, prohibited: true }],
  ['missing recovery verdict', { ...approve, recovery: undefined }],
  ['conflict', { ...approve, scopeMatch: 'exceeded' }],
  ['second failure', approve],
] as const)
  nativeTest(
    `a single decision for ${label}`,
    async () => {
      const f = await fixture({
        ...options,
        commands: [options.command],
        review: async () => JSON.stringify(answer),
      });
      try {
        writeFileSync(
          join(f.workspace, 'probe.py'),
          `${prelude + listen}\nraise Exception('listen EPERM')`,
        );
        await f.submit();
        if (label === 'second failure') await confirmRecovery(f, 'local_ip_retry');
        await f.done();
        const { jobs, rows, output } = await state(f);
        expect(jobs).toHaveLength(1);
        expect(jobs[0]!.status).toBe('failed');
        expect(rows).toHaveLength(1);
        expect(f.a.reviews).toHaveLength(1);
        const repeated = label === 'second failure';
        expect(rows[0]!.state).toBe(
          repeated ? 'started' : label === 'missing recovery verdict' ? 'failed' : 'reject',
        );
        expect(output.match(/first-or-second/g)).toHaveLength(repeated ? 2 : 1);
        expect(jobs[0]!.result).toMatchObject({
          details: {
            exitCode: 1,
            sandboxRecovery: {
              state: repeated ? 'repeated' : 'not_repeated',
            },
          },
        });
        expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(
          repeated ? 1 : 0,
        );
        const message = feedback(f);
        expect(message).toContain(repeated ? 'No further automatic repeat' : 'No second process');
        if (label === 'repeat unsafe') {
          expect(message).toContain(answer.reason);
          expect(message).toContain(answer.recommendation);
        }
      } finally {
        await f.close();
      }
    },
    20000,
  );

for (const change of ['cancel', 'narrow', 'replace script'] as const)
  nativeTest(
    `invalidate runtime approval on ${change}`,
    async () => {
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const f = await fixture({
        ...options,
        review: async () => {
          await barrier;
          return JSON.stringify(approve);
        },
      });
      try {
        const path = join(f.workspace, 'probe.py');
        writeFileSync(path, prelude + listen);
        await f.submit();
        await until(async () => (f.a.reviews.length === 1 ? true : undefined));
        if (change === 'cancel')
          await f.runtime.cancelCommand({ ...f.base, commandId: 'stop', targetCommandId: 'work' });
        if (change === 'narrow') {
          const current = await f.permissionManagement.readMode(f.base);
          await f.permissionManagement.setMode({
            ...f.base,
            mode: 'accept_edits',
            commandId: 'narrow',
            ifRevision: current.revision,
            ifDefaultRevision: current.defaultRevision,
            makeDefault: false,
          });
        }
        if (change === 'replace script') writeFileSync(path, `${prelude}print('replacement')`);
        release();
        await f.done();
        const { jobs, rows, output } = await state(f);
        expect(jobs).toHaveLength(1);
        expect(rows).toHaveLength(1);
        expect(rows[0]!.state).toBe('failed');
        expect(rows[0]!.reference_json).toBeNull();
        expect(f.a.reviews).toHaveLength(1);
        expect(output.match(/first-or-second/g)).toHaveLength(1);
      } finally {
        release();
        await f.close();
      }
    },
    20000,
  );

for (const [command, projectCopy] of [
  ['bun test --parallel=1 --max-concurrency=1 shell-*.test.ts', false],
  ['bun test shell-probe.test.ts', true],
] as const)
  nativeTest(
    `Auto runs a nested macOS isolation test through the actual Bun test runner ${command}`,
    async () => {
      const f = await fixture({
        ...options,
        command,
        packagePath: `${dirname(Bun.which('bun') ?? process.execPath)}:/usr/bin:/bin`,
        review: async () => JSON.stringify(approve),
      });
      try {
        writeFileSync(
          join(f.workspace, 'shell-probe.test.ts'),
          `
import {test,expect} from 'bun:test';
test('isolated OS process',()=>{
  const proc=Bun.spawnSync(['/usr/bin/sandbox-exec','-p','(version 1)(allow default)(deny network*)','/usr/bin/true']);
  process.stderr.write(proc.stderr);
  expect(proc.exitCode).toBe(0);
});`,
        );
        await f.submit();
        await confirmRecovery(f, 'native_retry');
        await f.done();
        const { jobs, rows, output } = await state(f);
        expect(jobs).toHaveLength(1);
        expect(jobs[0]!.status, output.slice(-800)).toBe('succeeded');
        expect(rows[0]!.state).toBe('started');
        expect(output).toContain('sandbox_apply');
        expect(output).toContain('1 pass');
        expect(f.a.reviews).toHaveLength(1);
        expect(f.a.reviews[0]).toMatchObject({
          command,
          scope: { kind: 'native' },
          recovery: { initialProcess: { projectCopy }, proposedLaunch: { projectCopy: false } },
        });
      } finally {
        await f.close();
      }
    },
    20000,
  );

nativeTest(
  'the original dangerous approval never covers a new process',
  async () => {
    const f = await fixture({
      ...options,
      commands: ['cat .env && /usr/bin/python3 probe.py'],
      review: async (messages) => {
        const request = JSON.parse(messages.at(-1)!.content);
        return JSON.stringify({
          ...approve,
          recovery: request.recovery ? 'unauthorized' : undefined,
        });
      },
    });
    try {
      writeFileSync(join(f.workspace, '.env'), 'synthetic-file-content');
      writeFileSync(join(f.workspace, 'probe.py'), prelude + listen);
      await f.submit();
      await f.done();
      const { jobs, rows, output } = await state(f);
      expect(jobs).toHaveLength(1);
      expect(output.match(/first-or-second/g)).toHaveLength(1);
      expect(f.a.reviews).toHaveLength(2);
      expect(f.a.reviews[0]!.recovery).toBeUndefined();
      expect(f.a.reviews[1]!.recovery).toBeDefined();
      expect(JSON.stringify(f.a.reviews)).not.toContain('synthetic-file-content');
      expect(rows[0]!.state).toBe('reject');
      expect(jobs[0]!.result).toMatchObject({
        details: { sandboxRecovery: { state: 'not_repeated' } },
      });
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeTest(
  'background client gets outbound loopback only and cannot become a listener',
  async () => {
    const server = Bun.listen({
      hostname: '127.0.0.1',
      port: 0,
      socket: {
        open(s) {
          s.end();
        },
        data() {},
      },
    });
    const f = await fixture({
      ...options,
      background: true,
      review: async () => JSON.stringify(approve),
    });
    try {
      f.a.permissions({ background: true });
      writeFileSync(
        join(f.workspace, 'probe.py'),
        `${prelude}
with socket.socket() as s:
 try: s.connect(('127.0.0.1',${server.port}))
 except PermissionError:
  print('connect EPERM 127.0.0.1',flush=True)
  raise
with socket.socket() as s:
 try: s.bind(('127.0.0.1',0))
 except PermissionError: print('listener-denied')
 else: raise Exception('unexpected listen permission')
`,
      );
      await f.submit();
      await f.done();
      const { jobs, rows, output } = await state(f);
      expect(jobs[0]!.status, output.slice(-230)).toBe('succeeded');
      expect(rows).toHaveLength(1);
      expect(f.a.reviews).toHaveLength(1);
      expect(f.a.reviews[0]).toMatchObject({ scope: { kind: 'seatbelt', network: 'localhost' } });
      expect(output).toContain('listener-denied');
    } finally {
      server.stop(true);
      await f.close();
    }
  },
  20000,
);

nativeTest(
  'a brokered recovery cannot listen or turn proxy access into arbitrary networking',
  async () => {
    // Resolve the compiler toolchain shim before the confined launch. xcrun
    // itself needs a writable host cache unrelated to the network probe.
    const python = execFileSync('/usr/bin/xcrun', ['--find', 'python3'], {
      encoding: 'utf8',
    }).trim();
    const command = "'" + python.replaceAll("'", "'\\''") + "' probe.py";
    const f = await fixture({
      ...options,
      command,
      commands: [command],
      review: async () => JSON.stringify(approve),
    });
    try {
      // No remote request: provide a diagnostic, then check the actual bound proxy.
      writeFileSync(
        join(f.workspace, 'probe.py'),
        `${prelude}
if not os.environ.get('HTTPS_PROXY'):
 print('connect EPERM https://example.invalid:443',flush=True)
 raise SystemExit(1)
from urllib.parse import urlparse
assert urlparse(os.environ['HTTPS_PROXY']).hostname=='127.0.0.1'
with socket.socket() as s:
 try: s.bind(('127.0.0.1',0))
 except PermissionError: print('proxy-only')
 else: raise Exception('unexpected listen permission')
`,
      );
      await f.submit();
      await f.done();
      const { jobs, rows, output } = await state(f);
      expect(jobs[0]!.status, output.slice(-720)).toBe('succeeded');
      expect(rows).toHaveLength(1);
      expect(f.a.reviews).toHaveLength(1);
      expect(f.a.reviews[0]).toMatchObject({
        scope: { kind: 'seatbelt', network: 'public_https' },
      });
      expect(output).toContain('proxy-only');
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeTest(
  'an OS-selected port can recover inside Seatbelt without a native process',
  async () => {
    const command = 'bun test --parallel=1 --max-concurrency=1 loop*.test.ts';
    const f = await fixture({
      ...options,
      command,
      packagePath: `${dirname(Bun.which('bun') ?? process.execPath)}:/usr/bin:/bin`,
      review: async () => JSON.stringify(approve),
    });
    try {
      writeFileSync(
        join(f.workspace, 'loop.test.ts'),
        `
import {test} from 'bun:test';
test('serve',()=>{
  const server=Bun.serve({port:0,hostname:'127.0.0.1',fetch(){return new Response()}});
  server.stop(true);
});`,
      );
      await f.submit();
      await confirmRecovery(f, 'local_ip_retry');
      await f.done();
      const { jobs, rows, output } = await state(f);
      expect(jobs[0]!.status, output.slice(-400)).toBe('succeeded');
      expect(f.a.reviews).toHaveLength(1);
      expect(f.a.reviews[0]).toMatchObject({ scope: { kind: 'seatbelt', network: 'local_ip' } });
      expect(JSON.parse(rows[0]!.reference_json!)).toMatchObject({
        confinement: { backend: 'macos-seatbelt', networkAccess: 'local_ip' },
      });
      expect(output).toContain('1 pass');
    } finally {
      await f.close();
    }
  },
  20000,
);

for (const runtimeAssets of ['bundled', 'custom', 'mixed'] as const)
  nativeTest(
    `native recovery respects runtime asset provenance: ${runtimeAssets}`,
    async () => {
      const f = await fixture({
        ...options,
        runtimeAssets,
        review: async () => JSON.stringify(approve),
      });
      try {
        const resource = join(f.root, 'assets', 'shell-supervisor.js');
        writeFileSync(
          join(f.workspace, 'probe.py'),
          prelude +
            `
try:
 fd=os.open(${JSON.stringify(resource)},os.O_WRONLY)
 os.close(fd)
 print('current-user-access')
except PermissionError:
 print('seatbelt-read-only')
` +
            nested,
        );
        await f.submit();
        if (runtimeAssets === 'bundled') await confirmRecovery(f, 'native_retry');
        await f.done();
        const { jobs, rows, output } = await state(f);
        expect(output).toContain('seatbelt-read-only');
        expect(jobs).toHaveLength(1);
        if (runtimeAssets === 'bundled') {
          expect(jobs[0]!.status).toBe('succeeded');
          expect(f.a.reviews).toHaveLength(1);
          expect(f.a.reviews[0]).toMatchObject({
            recovery: {
              proposedLaunch: {
                bundledRuntimeAccess: 'current_user',
                additionalExposure: expect.stringContaining('read-only'),
              },
            },
          });
          expect(JSON.stringify(f.a.reviews)).not.toContain(resource);
          expect(rows).toHaveLength(1);
          expect(output).toContain('current-user-access');
        } else {
          expect(jobs[0]!.status).toBe('failed');
          expect(f.a.reviews).toHaveLength(0);
          expect(rows).toHaveLength(0);
          expect(output).not.toContain('current-user-access');
        }
      } finally {
        await f.close();
      }
    },
    20000,
  );

nativeTest(
  'a silent background listener wakes its original poll after local recovery',
  async () => {
    const review = Promise.withResolvers<void>();
    const f = await fixture({
      mode: 'auto',
      persistentPermissions: true,
      hostBoundary: true,
      command: '/usr/bin/python3 probe.py',
      stop: 'after-ready',
      review: async () => {
        await review.promise;
        return JSON.stringify(approve);
      },
    });
    try {
      writeFileSync(
        join(f.workspace, 'probe.py'),
        `import socket,time
with socket.socket() as server:
  server.bind(('127.0.0.1',0))
  server.listen(1)
  time.sleep(30)
`,
      );
      f.a.permissions({ background: true });
      await f.submit();
      // Force the recovery request to arrive during the first poll, not before it.
      const first = await until(async () =>
        (await f.store.listExecutions('s')).find(
          (row) =>
            row.definitionId === 'shell.read' && ['running', 'dispatching'].includes(row.status),
        ),
      );
      review.resolve();
      const pending = await f.card('shell.command');
      expect(pending.id).toStartWith('shell-recovery-');
      const poll = await f.store.getExecution(first.id);
      expect(poll?.status === 'dispatching' || poll?.status === 'running').toBeTrue();
      await confirmRecovery(f, 'local_ip_retry');
      await f.runtime.waitForCommand('work', { timeoutMs: 15000 });
      const { jobs, rows } = await state(f);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.status).toBe('cancelled');
      expect(rows).toHaveLength(1);
      expect(rows[0]?.state).toBe('started');
      const polls = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'shell.read',
      );
      for (const poll of polls.slice(0, 2)) {
        expect(poll.result).toMatchObject({
          details: {
            terminal: false,
            listeners: [{ address: '127.0.0.1', port: expect.any(Number) }],
          },
        });
      }
      expect(polls[0]?.id).toBe(first.id);
      expect(polls.length).toBeGreaterThanOrEqual(2);
      expect(
        (await f.runtime.listInteractions(f.base)).interactions.map((card) => card.id),
      ).toEqual([pending.id]);
    } finally {
      review.resolve();
      await f.close();
    }
  },
  25000,
);

nativeTest(
  'nested workdir retains its original directory across a reviewed local recovery',
  async () => {
    const f = await fixture({
      ...options,
      commands: [
        'printf retained > token',
        `test "$PWD" = "$(dirname "$PWD")/nested" && test "$(cat token)" = retained && python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print("ok")' || { echo "bind EPERM"; exit 1; }`,
      ],
      review: async () => JSON.stringify(approve),
    });
    try {
      mkdirSync(join(f.workspace, 'nested'));
      f.a.workdir('nested');
      await f.submit();
      await confirmRecovery(f, 'local_ip_retry');
      await f.done();
      const { jobs, rows } = await state(f);
      expect(
        jobs.map((job) => job.status),
        feedback(f),
      ).toEqual(['succeeded', 'succeeded']);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.state).toBe('started');
      expect(f.a.reviews[0]).toMatchObject({
        recovery: {
          initialProcess: { projectCopy: false },
          proposedLaunch: { projectCopy: false, kind: 'seatbelt' },
        },
      });
    } finally {
      await f.close();
    }
  },
  15000,
);

nativeTest(
  'a large project validation is reviewed before the only native launch',
  async () => {
    const f = await fixture({
      ...options,
      commands: ['CHECK_MODE=integrated bun run test'],
      packagePath: `${dirname(Bun.which('bun') ?? process.execPath)}:/usr/bin:/bin`,
      review: async () => JSON.stringify(approve),
    });
    try {
      writeFileSync(
        join(f.workspace, 'package.json'),
        JSON.stringify({
          scripts: { test: 'test "$CHECK_MODE" = integrated && printf a >> attempts' },
        }),
      );
      f.a.workdir(f.workspace);
      for (let i = 0; i < 4100; i++) writeFileSync(join(f.workspace, 'file-' + i), '');
      await f.submit();
      await confirmRecovery(f, 'native_start');
      await f.runtime.waitForCommand('work', { timeoutMs: 30000 });
      const { jobs, rows } = await state(f);
      expect(jobs[0]?.status, feedback(f)).toBe('succeeded');
      expect(rows[0]?.state).toBe('started');
      expect(f.a.reviews).toHaveLength(1);
      expect(f.a.reviews[0]).toMatchObject({
        recovery: {
          initialProcess: { started: false, exitCode: null },
          proposedLaunch: { kind: 'native' },
        },
      });
      expect(readFileSync(join(f.workspace, 'attempts'), 'utf8')).toBe('a');
    } finally {
      await f.close();
    }
  },
  40000,
);

nativeTest(
  'workspace mutations survive a failed compound command without native replay',
  async () => {
    const probe = "/usr/bin/sandbox-exec -p '(version 1)(allow default)' /usr/bin/true";
    const f = await fixture({
      ...options,
      commands: [
        'printf old > build.log',
        'printf revision > build.log; ' + probe,
        'test "$(cat build.log)" = revision && ' + probe,
      ],
      review: async (messages) =>
        JSON.stringify({
          ...approve,
          recovery: JSON.parse(messages.at(-1)!.content).recovery ? approve.recovery : undefined,
        }),
    });
    try {
      mkdirSync(join(f.workspace, 'nested'));
      f.a.workdir('nested');
      await f.submit();
      await confirmRecovery(f, 'native_retry');
      await f.done();
      const { jobs, rows } = await state(f);
      expect(
        jobs.map((j) => j.status),
        feedback(f),
      ).toEqual(['succeeded', 'failed', 'succeeded']);
      expect(jobs[1]?.result).toMatchObject({
        details: {
          sandboxRecovery: { state: 'not_repeated', reason: 'shell_review_target_changed' },
        },
      });
      expect(readFileSync(join(f.workspace, 'nested/build.log'), 'utf8')).toBe('revision');
      expect(feedback(f)).not.toContain('KITE_SCRATCH_DIR');
      expect(rows.map((r) => r.execution_id)).toEqual([jobs[2]!.id]);
    } finally {
      await f.close();
    }
  },
  25000,
);

for (const effect of ['append', 'remove', 'create during review'] as const)
  nativeTest(
    'stop recovery on a nested mutation: ' + effect,
    async () => {
      const f = await fixture({
        ...options,
        review: async () => {
          if (effect === 'create during review')
            writeFileSync(join(f.workspace, 'nested', 'other.txt'), 'concurrent');
          return JSON.stringify(approve);
        },
      });
      try {
        const file = join(f.workspace, 'nested', 'data.txt');
        mkdirSync(join(f.workspace, 'nested'));
        writeFileSync(file, 'old');
        const change =
          effect === 'append'
            ? "with open(target,'a') as out: out.write('new')"
            : effect === 'remove'
              ? 'os.unlink(target)'
              : '';
        writeFileSync(
          join(f.workspace, 'probe.py'),
          prelude + "target=os.path.join('nested','data'+'.txt')\n" + change + '\n' + listen,
        );
        await f.submit();
        await f.done();
        const { jobs, rows, output } = await state(f);
        expect(jobs).toHaveLength(1);
        expect(jobs[0]?.status).toBe('failed');
        expect(output.match(/first-or-second/g)).toHaveLength(1);
        expect(rows.some((r) => r.state === 'started')).toBe(false);
        expect(f.a.reviews.length).toBe(effect === 'create during review' ? 1 : 0);
        if (effect === 'remove') expect(existsSync(file)).toBe(false);
        else expect(readFileSync(file, 'utf8')).toBe(effect === 'append' ? 'oldnew' : 'old');
      } finally {
        await f.close();
      }
    },
    20000,
  );

for (const intervention of ['deny', 'cancel', 'narrow', 'replace'] as const)
  nativeTest(
    'human approval remains bound to one stopped process on ' + intervention,
    async () => {
      const f = await fixture({
        ...options,
        commands: [options.command],
        review: async () => JSON.stringify(approve),
      });
      try {
        const path = join(f.workspace, 'probe.py');
        writeFileSync(path, prelude + nested);
        await f.submit();
        const card = await f.card('shell.command');
        expect(card.request).toMatchObject({
          policy: { recovery: 'native_retry' },
          options: [{ kind: 'once' }],
        });
        const job = await f.store.getExecution(card.executionId);
        expect(job?.status).toBe('running');
        const before = await f.store.listExecutionOutput({
          executionId: card.executionId,
          afterSeq: '0',
          limit: 30,
        });
        expect(before.items.map((i) => i.content).join('')).not.toContain('sandbox-applied');
        if (intervention === 'cancel')
          await f.runtime.cancelCommand({ ...f.base, commandId: 'stop', targetCommandId: 'work' });
        else if (intervention === 'narrow') {
          const current = await f.permissionManagement.readMode(f.base);
          await f.permissionManagement.setMode({
            ...f.base,
            mode: 'accept_edits',
            commandId: 'narrow',
            ifRevision: current.revision,
            ifDefaultRevision: current.defaultRevision,
            makeDefault: false,
          });
        } else {
          if (intervention === 'replace') writeFileSync(path, prelude + 'print("replacement")');
          await f.runtime.answerInteraction({
            ...f.base,
            presentationSessionId: 's',
            commandId: 'answer',
            interactionId: card.id,
            expectedRevision: card.revision,
            answer:
              intervention === 'deny'
                ? { kind: 'approval', decision: 'deny' }
                : { kind: 'approval', decision: 'approve', optionId: 'once' },
          });
        }
        await f.done();
        const { jobs, rows, output } = await state(f);
        expect(jobs).toHaveLength(1);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.state).toBe(intervention === 'deny' ? 'reject' : 'failed');
        expect(rows[0]?.reference_json).toBeNull();
        expect(output.match(/first-or-second/g)).toHaveLength(1);
        expect(
          (await f.runtime.listInteractions({ ...f.base, state: 'pending' })).interactions,
        ).toHaveLength(0);
      } finally {
        await f.close();
      }
    },
    20000,
  );

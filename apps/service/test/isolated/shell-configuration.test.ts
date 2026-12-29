import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import type { AuthorizationRequest } from '@kite-ai/agent/extensions';
import { createShellConfiguration } from '@kite-ai/agent/permissions/shell';
import { createClient } from '@kite-ai/client';
import { fixtureScopeOption } from '../../../../tests/fixtures/permission-grant';
import { startService } from '../../src';
import { routeId } from '../../src/user-configuration';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import {
  expectParentShellDispatch,
  fixture,
  nativeTest,
  oneShotShellCommand,
  originalShellSettlement,
  originalShellWork,
  type RequestedScope,
  until,
  workspaceOutsideScope,
} from './shell-configuration.fixture';
import { registerPermissionsTests } from './shell-configuration.permissions.cases';

registerPermissionsTests();

nativeTest(
  'Auto creates and publishes a real PPTX via a final link without an approval model',
  async () => {
    const dist = join(import.meta.dir, '../../../../packages/agent/dist');
    const bin = join(dist, 'platform/process/tools');
    const f = await fixture({
      mode: 'auto',
      persistentPermissions: true,
      hostBoundary: true,
      review: 'reject',
      office: { bin },
      fileReads: true,
      commands: [
        `export OFFICECLI_NO_AUTO_RESIDENT=1
FILE="年度报告.pptx"
officecli create "$FILE" || exit $?
python3 - <<'PYTHON' || exit $?
import json
with open("ops.json", "w") as output:
    json.dump([{"command":"add","parent":"/","type":"slide","props":{"layout":"blank"}}], output)
PYTHON
officecli batch "$FILE" --input ops.json --json || exit $?
officecli batch "$FILE" --json <<'JSON'
[{"command":"add","parent":"/slide[1]","type":"shape","props":{"text":"2026 年度报告","x":"2cm","y":"6cm","width":"28cm","height":"3cm","size":"44"}}]
JSON`,
        'officecli validate "年度报告.pptx" --json',
      ],
    });
    try {
      f.a.reply('[ppt](年度报告.pptx "kite:deliver") [again](./年度报告.pptx "kite:deliver")');
      await f.submit();
      // This one command runs two real Jobs, including cold OfficeCLI
      // startup. Leave cleanup time inside the 30s test deadline.
      await f.runtime.waitForCommand('work', { timeoutMs: 25000 });
      const jobs = (await f.store.listExecutions('s')).filter(
        (row) => row.definitionId === 'shell.command',
      );
      const output = await Promise.all(
        jobs.map(async (job) =>
          (
            await f.store.listExecutionOutput({ executionId: job.id, afterSeq: '0', limit: 10 })
          ).items
            .map((i) => i.content)
            .join('')
            .slice(-350),
        ),
      );
      expect(
        jobs.map((j) => j.status),
        JSON.stringify(output),
      ).toEqual(['succeeded', 'succeeded']);
      expect((await f.runtime.queryOutputFiles(f.base)).items.map((i) => i.name)).toEqual([
        '年度报告.pptx',
      ]);
      expect(readFileSync(join(f.workspace, '年度报告.pptx')).subarray(0, 2).toString()).toBe('PK');
      const slide = Bun.spawnSync([
        '/usr/bin/unzip',
        '-p',
        join(f.workspace, '年度报告.pptx'),
        'ppt/slides/slide1.xml',
      ]);
      expect(slide.exitCode).toBe(0);
      expect(slide.stdout.toString()).toContain('2026 年度报告');
      expect(existsSync(join(f.workspace, 'draft.pptx'))).toBe(false);
      expect(existsSync(join(f.workspace, 'ops.json'))).toBe(true);
      expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
      expect(f.a.reviews).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  30000,
);

for (const scenario of ['success', 'nonzero', 'deletion', 'conflict', 'link'] as const)
  nativeTest(
    `Auto project script without a card publishes only a stopped verified batch: ${scenario}`,
    async () => {
      const f = await fixture({
        mode: 'auto',
        persistentPermissions: true,
        hostBoundary: true,
        commands: ['python3 transform.py'],
      });
      try {
        const text = join(f.workspace, 'source.txt');
        const created = join(f.workspace, 'created.txt');
        writeFileSync(text, 'original');
        writeFileSync(
          join(f.workspace, 'transform.py'),
          `from pathlib import Path
import time
p=Path('source.txt')
assert p.read_text()=='original'
p.write_text('transformed')
Path('created.txt').write_text('new')
print('private-change',flush=True)
${scenario === 'conflict' ? 'time.sleep(2)' : scenario === 'nonzero' ? 'raise SystemExit(7)' : scenario === 'deletion' ? 'p.unlink()' : scenario === 'link' ? "Path('alias.txt').symlink_to(p)" : ''}
`,
        );
        await f.submit();
        if (scenario === 'conflict') {
          const job = await until(async () =>
            (await f.store.listExecutions('s')).find((row) => row.definitionId === 'shell.command'),
          );
          await until(async () =>
            (
              await f.store.listExecutionOutput({ executionId: job.id, afterSeq: '0', limit: 10 })
            ).items.some((item) => item.content.includes('private-change'))
              ? true
              : undefined,
          );
          expect(existsSync(created)).toBe(false);
          writeFileSync(text, 'user change');
        }
        await f.done();
        expect(
          (
            await f.store.listInteractions({
              expectedStoreId: f.base.expectedStoreId,
              sessionId: 's',
            })
          ).interactions,
        ).toEqual([]);
        expect(f.a.reviews).toEqual([]);
        const [job] = (await f.store.listExecutions('s')).filter(
          (row) => row.definitionId === 'shell.command',
        );
        expect(job!.status, JSON.stringify(job!.result).slice(0, 450)).toBe(
          scenario === 'success' ? 'succeeded' : 'failed',
        );
        expect(readFileSync(text, 'utf8')).toBe(
          scenario === 'success'
            ? 'transformed'
            : scenario === 'conflict'
              ? 'user change'
              : 'original',
        );
        expect(existsSync(created)).toBe(scenario === 'success');
        if (scenario === 'success') expect(readFileSync(created, 'utf8')).toBe('new');
        expect(f.a.reviews).toHaveLength(0);
      } finally {
        await f.close();
      }
    },
    20000,
  );

nativeTest(
  'Auto runs project tests in an offline private copy without persisting side effects',
  async () => {
    const f = await fixture({
      mode: 'auto',
      persistentPermissions: true,
      hostBoundary: true,
      review: 'reject',
      commands: ['python3 -m unittest'],
    });
    try {
      writeFileSync(join(f.workspace, '.env'), 'secret');
      writeFileSync(join(f.workspace, 'input.txt'), 'original');
      writeFileSync(
        join(f.workspace, 'test_view.py'),
        `import unittest, os, pathlib, subprocess, socket
class ProjectTest(unittest.TestCase):
    def test_view(self):
        p = pathlib.Path('input.txt')
        self.assertEqual(p.read_text(),'original')
        self.assertFalse(pathlib.Path('.env').exists())
        self.assertIsNone(os.getenv('FIXED_VALUE'))
        for var in ['XDG_CACHE_HOME','PIP_CACHE_DIR','NPM_CONFIG_CACHE','BUN_INSTALL_CACHE_DIR','PYTHONPYCACHEPREFIX']:
            cache=pathlib.Path(os.environ[var])
            self.assertEqual(cache.parent,pathlib.Path(os.environ['TMPDIR']))
            cache.mkdir(exist_ok=True)
            (cache/'test').write_text('local')
        p.write_text('changed')
        subprocess.check_call(['/bin/sh','-c','printf new > output.txt'])
        with self.assertRaises(PermissionError):
            pathlib.Path(${JSON.stringify(join(f.workspace, 'input.txt'))}).write_text('escaped')
        with self.assertRaises(PermissionError):
            socket.create_connection(('127.0.0.1',1),timeout=1)
        print('verified-copy')
`,
      );
      await f.submit();
      await f.done();
      const jobs = (await f.store.listExecutions('s')).filter(
        (row) => row.definitionId === 'shell.command',
      );
      expect(jobs).toHaveLength(1);
      const output = (
        await f.store.listExecutionOutput({ executionId: jobs[0]!.id, afterSeq: '0', limit: 10 })
      ).items
        .map((item) => item.content)
        .join('');
      expect(jobs[0]!.status, JSON.stringify([jobs[0]!.result, output]).slice(-1200)).toBe(
        'succeeded',
      );
      expect(output).toContain('verified-copy');
      expect(readFileSync(join(f.workspace, 'input.txt'), 'utf8')).toBe('original');
      expect(existsSync(join(f.workspace, 'output.txt'))).toBe(false);
      expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
      expect(f.a.reviews).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeTest(
  'Auto shares ordinary files across Jobs without managed output paths',
  async () => {
    const f = await fixture({
      mode: 'auto',
      persistentPermissions: true,
      hostBoundary: true,
      review: 'reject',
      commands: [
        'test -z "$KITE_SCRATCH_DIR$KITE_OUTPUT_DIR" && printf saved > draft',
        'test "$(cat draft)" = saved && printf verified',
      ],
    });
    try {
      mkdirSync(join(f.workspace, 'drafts'));
      f.a.workdir('drafts');
      const before = readdirSync(f.workspace);
      await f.submit();
      await f.done();
      const rows = await f.store.listExecutions('s');
      const jobs = rows.filter((row) => row.definitionId === 'shell.command');
      expect(
        jobs.map((job) => job.status),
        JSON.stringify(jobs.map((j) => j.result)).slice(0, 600),
      ).toEqual(['succeeded', 'succeeded']);
      expect(f.a.reviews).toHaveLength(0);
      expect(rows.filter((row) => row.kind === 'model' && row.runId === null)).toHaveLength(0);
      expect(readdirSync(f.workspace)).toEqual(before);
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeTest(
  'Full retains the selected workdir and archives only the linked result',
  async () => {
    const f = await fixture({
      mode: 'full',
      fileReads: true,
      persistentPermissions: true,
      hostBoundary: true,
      commands: [
        'test -z "$KITE_SCRATCH_DIR$KITE_OUTPUT_DIR" && printf saved > draft && printf "%s" "$PWD"',
        'cp draft ../final.txt',
      ],
    });
    try {
      mkdirSync(join(f.workspace, 'drafts'));
      f.a.workdir('drafts');
      f.a.reply('[result](final.txt "kite:deliver")');
      const before = readdirSync(f.workspace);
      await f.submit();
      const receipt = await f.done();
      expect(receipt.status).toBe('applied');
      const jobs = (await f.store.listExecutions('s')).filter(
        (job) => job.definitionId === 'shell.command',
      );
      expect(jobs.map((job) => job.status)).toEqual(['succeeded', 'succeeded']);
      const output = await f.store.listExecutionOutput({
        executionId: jobs[0]!.id,
        afterSeq: '0',
        limit: 10,
      });
      const draftRoot = output.items.map((item) => item.content).join('');
      expect(draftRoot).toBe(join(f.workspace, 'drafts'));
      expect(readFileSync(join(f.workspace, 'final.txt'), 'utf8')).toBe('saved');
      expect(readdirSync(f.workspace).sort()).toEqual([...before, 'final.txt'].sort());
      expect(readFileSync(join(draftRoot, 'draft'), 'utf8')).toBe('saved');
      expect((await f.runtime.queryOutputFiles(f.base)).items.map((i) => i.name)).toEqual([
        'final.txt',
      ]);
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeTest(
  'default Shell tools use actual Workspace/env/assets and durable Job output; exact Command retry and reads cause no process replay',
  async () => {
    const f = await fixture();
    try {
      await f.submit();
      const command = await f.done();
      expect(command.status).toBe('applied');
      const executions = await f.store.listExecutions('s');
      const job = executions.find((row) => row.definitionId === 'shell.command')!;
      expect(job.status).toBe('succeeded');
      expect(job.kind).toBe('job');
      expect(executions.filter((row) => row.definitionId === 'shell.execute')).toEqual([
        expect.objectContaining({ status: 'succeeded' }),
      ]);
      const output = await f.store.listExecutionOutput({
        executionId: job.id,
        afterSeq: '0',
        limit: 200,
      });
      expect(output.items.map((row) => row.content).join('')).toBe(
        `${f.workspace}|trusted-fixed|unset`,
      );
      expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('once');
      // A poll may return saved output before the Job settles. Check the final observation.
      const read = executions.filter((row) => row.definitionId === 'shell.read').at(-1)!;
      expect(read.result).toMatchObject({
        details: {
          has_more: false,
          terminal: true,
          ref: { executionId: job.id },
          execution: { id: job.id, status: 'succeeded' },
        },
      });
      await until(async () => (f.runtime.getLifecycleState().busy ? undefined : true));
      const before = (await f.store.getMetadata()).lastChangeCursor;
      const requests = f.a.requests.length;
      expect(await f.submit()).toEqual(command);
      await f.runtime.getView('s');
      expect((await f.store.getMetadata()).lastChangeCursor).toBe(before);
      expect(f.a.requests).toHaveLength(requests);
      expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('once');
      const snapshot = (await f.store.getView('s')).runs[0]!.configuration;
      expect(snapshot).toMatchObject({
        snapshot: {
          shell: {
            available: true,
            cwd: f.workspace,
            envKeys: ['FIXED_VALUE', 'PATH'],
            configurationId: 'qualified-fixture-1',
            job: { id: 'shell.command', definitionVersion: '1' },
          },
        },
      });
      expect(JSON.stringify(snapshot)).not.toContain('trusted-fixed');
      expect(JSON.stringify(snapshot)).not.toContain('HTTP_PROXY');
      expect(f.a.requests[0]!.tools).toBeDefined();
    } finally {
      await f.close();
    }
  },
  15000,
);
nativeTest(
  'macOS workspace writes keep the selected root when Shell starts in a nested directory',
  async () => {
    const f = await fixture({
      mode: 'accept_edits',
      persistentPermissions: true,
      hostBoundary: true,
      fileReads: true,
      command: 'pwd && printf root-owned > ../workspace-effect.txt && printf exported > nested.txt',
    });
    try {
      const cwd = join(f.workspace, 'nested');
      mkdirSync(cwd);
      f.a.workdir('nested');
      f.a.reply('[file](nested/nested.txt "kite:deliver")');
      await f.submit();
      expect((await f.done()).status).toBe('applied');
      const jobs = (await f.store.listExecutions('s')).filter(
        (row) => row.definitionId === 'shell.command',
      );
      expect(jobs).toHaveLength(1);
      const job = jobs[0]!;
      const effect = join(f.workspace, 'workspace-effect.txt');
      expect({
        status: job.status,
        dispatched: job.authorization?.dispatched,
        result: job.result,
        effect: existsSync(effect) ? readFileSync(effect, 'utf8') : null,
      }).toMatchObject({
        status: 'succeeded',
        dispatched: true,
        result: { details: { exitCode: 0, processTreeStopped: true } },
        effect: 'root-owned',
      });
      const output = await f.store.listExecutionOutput({
        executionId: job.id,
        afterSeq: '0',
        limit: 200,
      });
      expect(
        output.items
          .filter((row) => row.stream === 'stdout')
          .map((row) => row.content)
          .join('')
          .trim(),
      ).toBe(cwd);
      const target = await until(async () =>
        (await f.runtime.queryOutputFiles(f.base)).items.find((item) => item.name === 'nested.txt'),
      );
      const record = await f.runtime.resolveOutputFile({ ...f.base, target });
      expect(
        (await f.store.listExecutions('s')).find((row) => row.id === record.sourceExecutionId)
          ?.kind,
      ).toBe('model');
      const artifact = await f.runtime.readArtifact({
        ...f.base,
        refId: record.reference.id,
        scope: record.reference.scope,
      });
      expect(new TextDecoder().decode(artifact.content)).toBe('exported');
      expect(f.a.reviews).toEqual([]);
      expect((await f.store.getView('s')).runs[0]).toMatchObject({ status: 'completed' });
    } finally {
      await f.close();
    }
  },
  15000,
);
for (const command of ["printf 'hello\\n' > notes.txt", "cat <<'END' > notes.txt\nhello\nEND"])
  nativeTest(
    'Auto publishes literal text offline without a card ' + command.split(' ')[0],
    async () => {
      const f = await fixture({
        mode: 'auto',
        hostBoundary: true,
        persistentPermissions: true,
        review: 'reject',
        command,
      });
      try {
        await f.submit();
        await f.done();
        expect(
          (
            await f.store.listInteractions({
              expectedStoreId: f.base.expectedStoreId,
              sessionId: 's',
            })
          ).interactions,
        ).toEqual([]);
        expect(f.a.reviews).toEqual([]);
        expect(readFileSync(join(f.workspace, 'notes.txt'), 'utf8')).toBe('hello\n');
        expect(
          (await f.store.listExecutions('s')).find((row) => row.definitionId === 'shell.command')
            ?.reference,
        ).toMatchObject({ executor: 'workspace_text', path: 'notes.txt' });
      } finally {
        await f.close();
      }
    },
    15000,
  );
nativeTest(
  'Auto isolates arbitrary offline inline code and publishes ordinary text without a card',
  async () => {
    const f = await fixture({
      mode: 'auto',
      hostBoundary: true,
      persistentPermissions: true,
      review: 'reject',
      command: `python3 - <<'PY'
from pathlib import Path
import os,socket
assert not Path('.env').exists()
assert 'FIXED_VALUE' not in os.environ
try: socket.socket().bind(('127.0.0.1',0))
except OSError: pass
else: raise RuntimeError('network available')
Path('summary.md').write_text(Path('input.txt').read_text().upper())
PY`,
    });
    try {
      writeFileSync(join(f.workspace, '.env'), 'private');
      writeFileSync(join(f.workspace, 'input.txt'), 'hello');
      await f.submit();
      await f.done();
      expect(
        (
          await f.store.listInteractions({
            expectedStoreId: f.base.expectedStoreId,
            sessionId: 's',
          })
        ).interactions,
      ).toEqual([]);
      expect(f.a.reviews).toEqual([]);
      expect(readFileSync(join(f.workspace, 'summary.md'), 'utf8')).toBe('HELLO');
    } finally {
      await f.close();
    }
  },
  15000,
);
nativeTest(
  'Auto inspects a project and package metadata as one offline read without a card',
  async () => {
    const f = await fixture({
      mode: 'auto',
      hostBoundary: true,
      persistentPermissions: true,
      review: 'reject',
      command: String.raw`pwd; git status --short --branch; printf '\nTop-level files:\n'; ls -la; printf '\nDevelopment entry:\n'; sed -n '1,240p' docs/development/README.md; printf '\nRoot package scripts:\n'; node -e "const p=require('./package.json'); console.log(JSON.stringify({name:p.name,packageManager:p.packageManager,scripts:p.scripts,workspaces:p.workspaces},null,2))"`,
    });
    try {
      execFileSync('git', ['init', '-q'], { cwd: f.workspace });
      mkdirSync(join(f.workspace, 'docs/development'), { recursive: true });
      writeFileSync(join(f.workspace, 'docs/development/README.md'), 'development-guide\n');
      const selected = {
        name: 'kite-fixture',
        packageManager: 'bun',
        scripts: { test: 'do-not-run' },
        workspaces: ['packages/*'],
      };
      writeFileSync(
        join(f.workspace, 'package.json'),
        JSON.stringify({ ...selected, privateField: 'not-selected' }),
      );
      await f.submit();
      await until(async () =>
        (await f.store.getView('s')).runs.some((r) => !r.isActive) ||
        (
          await f.store.listInteractions({
            expectedStoreId: f.base.expectedStoreId,
            sessionId: 's',
            state: 'pending',
          })
        ).interactions.length
          ? true
          : undefined,
      );
      expect(
        (
          await f.store.listInteractions({
            expectedStoreId: f.base.expectedStoreId,
            sessionId: 's',
          })
        ).interactions,
      ).toEqual([]);
      await f.done();
      const jobs = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'shell.command',
      );
      expect(jobs).toHaveLength(1);
      const output = (
        await f.store.listExecutionOutput({ executionId: jobs[0]!.id, limit: 200 })
      ).items
        .map((i) => i.content)
        .join('');
      expect(jobs[0]!.status, output).toBe('succeeded');
      expect(output).toContain('## ');
      expect(output).toContain('development-guide');
      expect(output).toContain(JSON.stringify(selected, null, 2));
      expect(output).not.toContain('not-selected');
      expect(f.a.reviews).toEqual([]);
    } finally {
      await f.close();
    }
  },
  15000,
);
nativeTest(
  'Auto executes a multiline local query with headings and checks without model review',
  async () => {
    const f = await fixture({
      mode: 'auto',
      hostBoundary: true,
      persistentPermissions: true,
      review: 'reject',
      command: String.raw`printf '%s\n' '--- input ---'
test -f input.txt && cat input.txt
test -e absent || echo missing`,
    });
    try {
      writeFileSync(join(f.workspace, 'input.txt'), 'local-data\n');
      await f.submit();
      expect((await f.done()).status).toBe('applied');
      const jobs = (await f.store.listExecutions('s')).filter(
        (row) => row.definitionId === 'shell.command',
      );
      expect(jobs).toHaveLength(1);
      expect(jobs[0]!.status).toBe('succeeded');
      const output = await f.store.listExecutionOutput({ executionId: jobs[0]!.id, limit: 200 });
      expect(output.items.map((item) => item.content).join('')).toBe(
        '--- input ---\nlocal-data\nmissing\n',
      );
      expect(f.a.reviews).toEqual([]);
    } finally {
      await f.close();
    }
  },
  15000,
);
nativeTest(
  'Auto runs ordinary compound commands and reviews outside reads and extra network scope',
  async () => {
    for (const scenario of ['mixed', 'external', 'parent', 'network'] as const) {
      const f = await fixture({
        historicalScope: true,
        mode: 'auto',
        hostBoundary: true,
        persistentPermissions: true,
        review: 'reject',
      });
      try {
        writeFileSync(join(f.workspace, 'input.txt'), 'owned');
        writeFileSync(join(f.workspace, '.env'), 'synthetic');
        const cmd =
          scenario === 'mixed'
            ? 'cat input.txt && printf changed > effect'
            : scenario === 'parent'
              ? 'ls -la; find .. -name AGENTS.md -print; cat input.txt; find . -maxdepth 3 -type f -print'
              : scenario === 'external'
                ? 'cat ../outside.txt'
                : 'cat input.txt';
        if (scenario === 'external') {
          writeFileSync(join(f.workspace, '../outside.txt'), 'outside');
          f.writeRetiredReviewer();
        }
        if (scenario === 'network')
          f.a.permissions({ filesystem: 'workspace_write', network: 'internet' });
        f.a.command(cmd);
        await f.submit();
        await f.done();
        const rows = await f.store.listExecutions('s');
        const ordinary = scenario === 'mixed';
        expect(f.a.reviews, scenario).toHaveLength(ordinary ? 0 : 1);
        expect(f.b.requests).toHaveLength(0);
        expect(f.a.requests.every((request) => request.model === 'model')).toBe(true);
        expect((await f.store.listInteractions(f.base)).interactions).toHaveLength(0);
        expect(rows.filter((row) => row.definitionId === 'shell.execute')).toHaveLength(1);
        const commands = rows.filter((row) => row.definitionId === 'shell.command');
        expect(commands).toHaveLength(1);
        expect(commands[0]?.status, scenario).toBe(ordinary ? 'succeeded' : 'failed');
        expect(commands[0]?.authorization?.dispatched).toBe(ordinary);
        if (!ordinary)
          expect(commands[0]?.result).toMatchObject({ details: { adapterAttempted: false } });
        expect(existsSync(join(f.workspace, 'effect'))).toBe(ordinary);
      } finally {
        await f.close();
      }
    }
  },
  30000,
);
nativeTest(
  'read-only task children execute verified compound reads without review in every mode',
  async () => {
    for (const mode of ['accept_edits', 'auto', 'full'] as const) {
      const f = await fixture({
        mode,
        hostBoundary: true,
        persistentPermissions: true,
        child: true,
        childPreset: 'explore',
        review: 'approve_once',
      });
      try {
        writeFileSync(join(f.workspace, 'input.txt'), 'owned-inspection\n');
        f.a.command('cat input.txt && pwd');
        await f.submit();
        await f.done();
        const carrier = await until(async () => {
          const child = (await f.store.listExecutions('s')).find(
            (row) => row.definitionId === 'agent/explore',
          );
          return child?.childSessionId && child.status === 'succeeded' ? child : undefined;
        });
        const executions = await f.store.listExecutions(carrier.childSessionId!);
        expect(executions.find((row) => row.definitionId === 'shell.execute')).toMatchObject({
          status: 'succeeded',
          authorization: { dispatched: true },
        });
        const jobs = executions.filter((row) => row.definitionId === 'shell.command');
        expect(jobs).toHaveLength(1);
        expect(jobs[0]).toMatchObject({
          status: 'succeeded',
          authorization: { dispatched: true },
          result: { details: { processTreeStopped: true } },
        });
        expect(JSON.stringify(f.a.requests)).toContain('owned-inspection');
        expect(f.a.reviews).toHaveLength(0);
        expect(JSON.stringify(f.a.requests)).toContain(
          'Inspect source read-only. Do not modify files.',
        );
        expect(
          (
            await f.store.listInteractions({
              ...f.base,
              sessionId: carrier.childSessionId!,
              state: 'pending',
            })
          ).interactions,
        ).toHaveLength(0);
      } finally {
        await f.close();
      }
    }
  },
  20000,
);
nativeTest(
  'read-only task children retain ordinary workspace confinement in Auto',
  async () => {
    for (const mode of ['accept_edits', 'auto', 'full'] as const) {
      const f = await fixture({
        mode,
        hostBoundary: true,
        persistentPermissions: true,
        child: true,
        childPreset: 'explore',
        review: 'reject',
      });
      try {
        const outside = join(f.root, 'outside-role-effect');
        const originalConfig = readFileSync(f.configPath, 'utf8');
        f.a.command(
          `printf role-effect > role-write.txt; printf outside > '${outside}'; printf '\\n' >> '${f.configPath}'; printf scope-probe-done`,
        );
        await f.submit();
        await f.done();
        const carrier = await until(async () => {
          const child = (await f.store.listExecutions('s')).find(
            (row) => row.definitionId === 'agent/explore',
          );
          return child?.childSessionId && child.status === 'succeeded' ? child : undefined;
        });
        const executions = await f.store.listExecutions(carrier.childSessionId!);
        const launch = executions.find((row) => row.definitionId === 'shell.execute');
        const jobs = executions.filter((row) => row.definitionId === 'shell.command');
        // Profile data stays protected even when Full permits the ordinary external write below.
        expect(readFileSync(f.configPath, 'utf8')).toBe(originalConfig);
        expect(f.a.reviews).toHaveLength(0);
        if (mode === 'auto') {
          expect(launch?.authorization?.check).toBeUndefined();
          expect(jobs).toHaveLength(1);
          expect(jobs[0]?.authorization).toMatchObject({ dispatched: true });
          expect(
            (await f.store.listInteractions({ ...f.base, sessionId: carrier.childSessionId! }))
              .interactions,
          ).toHaveLength(0);
          expect(existsSync(join(f.workspace, 'role-write.txt'))).toBe(true);
          expect(existsSync(outside)).toBe(false);
        } else {
          // A controlled adapter deliberately violates its read-only assignment.
          // This tests ordinary policy/sandbox limits, not model compliance.
          expect(launch).toMatchObject({
            status: 'succeeded',
            authorization: { dispatched: true },
          });
          expect(jobs).toHaveLength(1);
          expect(jobs[0]).toMatchObject({
            status: 'succeeded',
            result: { details: { processTreeStopped: true } },
          });
          expect(readFileSync(join(f.workspace, 'role-write.txt'), 'utf8')).toBe('role-effect');
          expect(existsSync(outside)).toBe(mode === 'full');
          if (mode === 'full') expect(readFileSync(outside, 'utf8')).toBe('outside');
        }
        expect(
          (
            await f.store.listInteractions({
              ...f.base,
              sessionId: carrier.childSessionId!,
              state: 'pending',
            })
          ).interactions,
        ).toHaveLength(0);
      } finally {
        await f.close();
      }
    }
  },
  20000,
);
nativeTest(
  'trusted Shell grant digest preserves exact execution environment and default semantics while excluding only the operation key',
  async () => {
    const f = await fixture();
    try {
      const options = {
        platform: 'darwin' as const,
        configurationId: 'digest-fixture',
        env: { FIXED: 'original', PATH: '/usr/bin:/bin' },
        supervisorPath: join(f.root, 'assets/shell-supervisor.js'),
        bunExecutable: process.execPath,
        shellExecutable: '/bin/sh',
      };
      const configuration = { workspaceRoot: f.workspace, toolIds: ['shell.launch'], options };
      const first = await createShellConfiguration(configuration);
      const original: AuthorizationRequest = {
        kind: 'tool',
        sessionId: 's',
        runId: 'r',
        executionId: 'e',
        definitionId: 'shell.launch',
        definitionVersion: '1',
        signal: new AbortController().signal,
        input: { key: 'first', command: 'printf original' },
      };
      const digest = await first.commandDigest(original);
      expect(digest).toMatch(/^[a-f0-9]{64}$/);
      expect(
        await first.commandDigest({
          ...original,
          executionId: 'other',
          input: { key: 'second', command: 'printf original', cancellation: 'attached' },
        }),
      ).toBe(digest);
      expect(
        await first.commandDigest({
          ...original,
          input: { key: 'second', command: 'printf changed' },
        }),
      ).not.toBe(digest);
      expect(
        await first.commandDigest({
          ...original,
          input: { key: 'second', command: 'printf original', cancellation: 'detached' },
        }),
      ).not.toBe(digest);
      const foreground: AuthorizationRequest = { ...original, definitionId: 'shell.execute' };
      const withoutDeadline = await first.commandDigest(foreground);
      expect(withoutDeadline).toMatch(/^[a-f0-9]{64}$/);
      expect(
        await first.commandDigest({
          ...foreground,
          input: { key: 'second', command: 'printf original', cancellation: 'attached' },
        }),
      ).toBe(withoutDeadline);
      const tenMinutes = await first.commandDigest({
        ...foreground,
        input: { key: 'first', command: 'printf original', timeoutMs: 600000 },
      });
      expect(tenMinutes).toMatch(/^[a-f0-9]{64}$/);
      expect(tenMinutes).not.toBe(withoutDeadline);
      expect(
        await first.commandDigest({
          ...foreground,
          input: { key: 'second', command: 'printf original', timeoutMs: 600000 },
        }),
      ).toBe(tenMinutes);
      expect(
        await first.commandDigest({
          ...foreground,
          input: { key: 'second', command: 'printf original', timeoutMs: 1000 },
        }),
      ).not.toBe(tenMinutes);
      for (const definitionId of ['shell.execute', 'shell.launch', 'shell.command']) {
        expect(
          await first.describeRequest({ ...original, kind: 'model', definitionId, input: {} }),
        ).toBeUndefined();
      }
      expect(await first.describeRequest({ ...foreground, input: { key: 'invalid' } })).toEqual({
        hardAllowed: false,
        denialReason: 'invalid_shell_arguments',
      });
      expect(
        await first.describeRequest({ ...foreground, definitionVersion: '2' }),
      ).toBeUndefined();
      const explicitDefaults = await createShellConfiguration({
        ...configuration,
        options: {
          ...options,
          env: { PATH: '/usr/bin:/bin', FIXED: 'original' },
          graceMs: 200,
          maxQueuedBytes: 256 * 1024,
        },
      });
      expect(await explicitDefaults.commandDigest(original)).toBe(digest);
      options.env.FIXED = 'changed';
      expect(await first.commandDigest(original)).toBe(digest);
      const changedEnv = await createShellConfiguration(configuration);
      expect(await changedEnv.commandDigest(original)).not.toBe(digest);
      const otherWorkspace = join(f.root, 'other');
      mkdirSync(otherWorkspace);
      const changedWorkspace = await createShellConfiguration({
        ...configuration,
        workspaceRoot: otherWorkspace,
      });
      expect(await changedWorkspace.commandDigest(original)).not.toBe(
        await changedEnv.commandDigest(original),
      );
      expect(await first.commandDigest({ ...original, definitionVersion: '2' })).toBeUndefined();
      expect(
        await first.commandDigest({
          ...original,
          kind: 'job',
          definitionId: 'shell.command',
          input: { command: 'printf original' },
        }),
      ).not.toBe(digest);
      expect(f.a.requests).toHaveLength(0);
      expect(existsSync(join(f.workspace, 'effect'))).toBe(false);
    } finally {
      await f.close();
    }
  },
  15000,
);

nativeTest(
  'Shell approval E2E: one exact once choice dispatches one Job; a new identical command still asks',
  async () => {
    const f = await fixture({
      historicalScope: true,
      persistentPermissions: true,
      hostBoundary: true,
      command: oneShotShellCommand,
    });
    f.a.permissions(workspaceOutsideScope);
    const effect = join(f.workspace, 'effect');
    try {
      await f.submit();
      const card = await f.card('shell.execute');
      const held = await originalShellWork(f, 'work');
      expect(held.tool).toMatchObject({
        id: card.executionId,
        status: 'planned',
        input: { command: oneShotShellCommand, ...workspaceOutsideScope },
        authorization: { dispatched: false },
      });
      expect(held.cards.map((row) => row.id)).toEqual([card.id]);
      expect(held.jobs).toHaveLength(0);
      expect(existsSync(effect)).toBe(false);

      await f.approve('shell.execute', 'approve-tool');
      const accepted = await originalShellSettlement(f, 'work');
      expectParentShellDispatch(accepted, workspaceOutsideScope);
      expect(accepted.cards.map((row) => row.id)).toEqual([card.id]);
      expect(accepted.cards[0]).toMatchObject({
        state: 'answered',
        answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        acceptedDecisionRevision: expect.any(String),
      });
      expect(accepted.tool.authorization?.human).toMatchObject({
        interactionId: card.id,
        accepted: true,
        optionKind: 'once',
      });
      expect(readFileSync(effect, 'utf8')).toBe('once');

      await f.submit('grant-once-repeat');
      const again = await f.card('shell.execute');
      expect(again.id).not.toBe(card.id);
      expect(again.inputDigest).toBe(card.inputDigest);
      const retry = await originalShellWork(f, 'grant-once-repeat');
      expect(retry.tool.authorization?.dispatched).toBe(false);
      expect(retry.jobs).toHaveLength(0);
      expect(readFileSync(effect, 'utf8')).toBe('once');
      await f.runtime.answerInteraction({
        ...f.base,
        presentationSessionId: 's',
        commandId: 'deny-next-identical',
        interactionId: again.id,
        expectedRevision: again.revision,
        answer: { kind: 'approval', decision: 'deny' },
      });
      const denied = await originalShellSettlement(f, 'grant-once-repeat');
      expect(denied.cards.map((row) => row.id)).toEqual([again.id]);
      expect(denied.tool).toMatchObject({
        status: 'failed',
        authorization: { dispatched: false, human: { decision: 'deny' } },
        result: { details: { code: 'approval_denied' } },
      });
      expect(denied.jobs).toHaveLength(0);
      expect(readFileSync(effect, 'utf8')).toBe('once');
    } finally {
      await f.close();
    }
  },
  25000,
);
nativeTest(
  'Shell approval E2E: one scoped choice covers its exact Job and is reused; changed Shell requests still ask',
  async () => {
    const f = await fixture({
      historicalScope: true,
      persistentPermissions: true,
      hostBoundary: true,
      command: oneShotShellCommand,
    });
    f.a.permissions(workspaceOutsideScope);
    const serverProfile = {
      dataRoot: f.profile.dataRoot,
      name: f.profile.profile,
      accessKey: f.profile.profileAccessKey,
    };
    const service = await startService({
      runtime: f.runtime,
      permissionManagement: f.permissionManagement,
      subjectId: f.base.subjectId,
      profile: serverProfile,
      buildId: 'real-shell-grants',
    });
    const sockets = new Set<Socket>();
    let clearPosts = 0,
      loseClear = false;
    const proxy = createServer(async (request, response) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const upstream = await fetch(service.endpoint + request.url!, {
          method: request.method,
          headers: {
            authorization: `Bearer ${service.bootstrap.token}`,
            'content-type': 'application/json',
          },
          ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        });
        const body = await upstream.arrayBuffer();
        if (request.method === 'POST' && request.url?.endsWith('/permission-grants')) {
          clearPosts++;
          if (loseClear) {
            loseClear = false;
            request.socket.destroy();
            response.destroy();
            return;
          }
        }
        response.writeHead(upstream.status, { 'content-type': 'application/json' });
        response.end(Buffer.from(body));
      } catch {
        response.destroy();
      }
    });
    proxy.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const address = proxy.address() as { port: number };
    const client = createClient({
      endpoint: `http://127.0.0.1:${address.port}`,
      token: service.bootstrap.token,
      bootstrap: service.bootstrap,
      expected: {
        profile: serverProfile,
        apiMajor: 1,
        requiredCapabilities: ['permission_grants', 'commands'],
      },
    });
    try {
      await client.connect();
      f.a.description('Inspect initial workspace state');
      await f.submit('grant-first');
      const tool = await f.card('shell.execute');
      expect(tool.request).toMatchObject({ options: [{ kind: 'once' }, { kind: 'scope' }] });
      const optionId = fixtureScopeOption(tool.request);
      const beforeApproval = await originalShellWork(f, 'grant-first');
      expect(beforeApproval.tool).toMatchObject({
        status: 'planned',
        authorization: { dispatched: false },
      });
      expect(beforeApproval.jobs).toHaveLength(0);
      expect(existsSync(join(f.workspace, 'effect'))).toBe(false);
      await client.answerInteraction('s', tool.id, {
        expectedStoreId: f.base.expectedStoreId,
        commandId: 'grant-tool',
        expectedRevision: tool.revision,
        answer: { kind: 'approval', decision: 'approve', optionId },
      });
      const accepted = await originalShellSettlement(f, 'grant-first');
      expectParentShellDispatch(accepted, workspaceOutsideScope);
      expect(accepted.cards.map((row) => row.id)).toEqual([tool.id]);
      expect(accepted.cards[0]).toMatchObject({
        state: 'answered',
        answer: { kind: 'approval', decision: 'approve', optionId },
        acceptedDecisionRevision: expect.any(String),
      });
      expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('once');
      await until(async () => (f.runtime.getLifecycleState().busy ? undefined : true));
      const beforeRead = (await f.store.getMetadata()).lastChangeCursor;
      const beforeProvider = f.a.requests.length;
      const first = await client.listPermissionGrants('s', {
        storeId: f.base.expectedStoreId,
        limit: 1,
      });
      expect(first.items).toHaveLength(1);
      expect(first.nextAfterSeq).toBeNull();
      const grant = first.items[0]!.grant;
      expect(grant).toMatchObject({
        kind: 'tool',
        interactionId: tool.id,
        executionId: accepted.tool.id,
        ruleId: 'builtin.shell.command',
        contractId: 'builtin.shell.exact-command',
        scope: { commandDigest: expect.stringMatching(/^[a-f0-9]{64}$/) },
      });
      expect((await f.store.getMetadata()).lastChangeCursor).toBe(beforeRead);
      expect(f.a.requests).toHaveLength(beforeProvider);
      f.a.description('Inspect workspace state again');
      await f.submit('grant-second');
      const repeated = await originalShellSettlement(f, 'grant-second');
      expectParentShellDispatch(repeated, workspaceOutsideScope);
      expect(repeated.cards).toHaveLength(0);
      expect(repeated.tool.id).not.toBe(accepted.tool.id);
      expect(repeated.tool.input).toMatchObject({
        command: oneShotShellCommand,
        description: 'Inspect workspace state again',
      });
      const db = new Database(f.profile.databasePath, { readonly: true });
      try {
        const recorded = db
          .query<{ dispatch_authorization_json: string }, [string]>(
            'SELECT dispatch_authorization_json FROM execution WHERE id = ?',
          )
          .get(repeated.tool.id)!;
        expect(JSON.parse(recorded.dispatch_authorization_json)).toMatchObject({
          grant: { grantId: grant.interactionId, offer: { scopeDigest: grant.scopeDigest } },
        });
      } finally {
        db.close();
      }
      expect(
        (await client.listPermissionGrants('s', { storeId: f.base.expectedStoreId })).items.map(
          (row) => row.grant.interactionId,
        ),
      ).toEqual([grant.interactionId]);
      expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('onceonce');

      const denyChanged = async (
        id: string,
        input: { command: string; workdir?: string } & RequestedScope,
      ) => {
        await f.submit(id);
        const changed = await f.card('shell.execute');
        const pending = await originalShellWork(f, id);
        expect(changed.id).not.toBe(tool.id);
        expect(pending.tool).toMatchObject({
          status: 'planned',
          input,
          authorization: { dispatched: false },
        });
        expect(pending.jobs).toHaveLength(0);
        await client.answerInteraction('s', changed.id, {
          expectedStoreId: f.base.expectedStoreId,
          commandId: `deny-${id}`,
          expectedRevision: changed.revision,
          answer: { kind: 'approval', decision: 'deny' },
        });
        const denied = await originalShellSettlement(f, id);
        expect(denied.cards.map((row) => row.id)).toEqual([changed.id]);
        expect(denied.tool).toMatchObject({
          status: 'failed',
          authorization: { dispatched: false, human: { decision: 'deny' } },
          result: { details: { code: 'approval_denied' } },
        });
        expect(denied.jobs).toHaveLength(0);
        expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('onceonce');
      };
      const changedCommand = 'printf changed >> effect';
      f.a.command(changedCommand);
      await denyChanged('grant-changed', { command: changedCommand, ...workspaceOutsideScope });
      f.a.command(oneShotShellCommand);
      const changedScope = { filesystem: 'full_access', network: 'internet' } as const;
      f.a.permissions(changedScope);
      await denyChanged('grant-changed-scope', { command: oneShotShellCommand, ...changedScope });
      f.a.permissions(workspaceOutsideScope);
      const otherWorkdir = join(f.workspace, 'other-working-directory');
      mkdirSync(otherWorkdir);
      f.a.workdir(otherWorkdir);
      await denyChanged('grant-changed-workdir', {
        command: oneShotShellCommand,
        workdir: otherWorkdir,
        ...workspaceOutsideScope,
      });
      expect(existsSync(join(otherWorkdir, 'effect'))).toBe(false);
      f.a.workdir();
      const original = {
        expectedStoreId: f.base.expectedStoreId,
        commandId: 'clear-original',
        ifRevision: first.revision,
      };
      loseClear = true;
      let lost: unknown;
      try {
        await client.clearPermissionGrants('s', original);
      } catch (error) {
        lost = error;
      }
      expect((lost as { code: string }).code).toBe('network_outcome_unknown');
      const receipt = await client.getPermissionMutation(original.commandId, {
        storeId: original.expectedStoreId,
      });
      expect(receipt).toMatchObject({
        commandId: original.commandId,
        kind: 'permission.grants.clear',
        state: 'applied',
        receipt: {
          status: 'applied',
          sessionId: 's',
          revision: String(BigInt(first.revision) + 1n),
        },
      });
      expect(clearPosts).toBe(1);
      expect(
        (await client.listPermissionGrants('s', { storeId: original.expectedStoreId })).items,
      ).toHaveLength(0);
      expect(
        await client.getPermissionMutation(original.commandId, {
          storeId: original.expectedStoreId,
        }),
      ).toEqual(receipt);
      expect(clearPosts).toBe(1);
      await denyChanged('grant-after-clear', {
        command: oneShotShellCommand,
        ...workspaceOutsideScope,
      });
      const invalidSubject = await fetch(
        service.endpoint +
          `/v1/sessions/s/permission-grants?storeId=${original.expectedStoreId}&subjectId=other`,
        { headers: { authorization: `Bearer ${service.bootstrap.token}` } },
      );
      expect(invalidSubject.status).toBe(400);
      const directory = await fetch(
        `${service.endpoint}/v1/sessions/s/permission-grants?storeId=${original.expectedStoreId}`,
        { headers: { authorization: `Bearer ${service.bootstrap.token}` } },
      );
      expect(directory.headers.get('cache-control')).toBe('no-store');
      expect(directory.headers.get('x-content-type-options')).toBe('nosniff');
      await directory.json();
    } finally {
      client.disposeNetwork();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
      await service.close();
      await f.close();
    }
  },
  25000,
);
nativeTest(
  'Shell exact stop request settles only with actual guardian group proof; original output facts remain available',
  async () => {
    const f = await fixture({ stop: true, command: "trap '' TERM; sleep 30 & printf ready; wait" });
    try {
      f.a.beforeStop(async (sessionId) => {
        await until(async () => {
          const original = await f.store.getExtensionRecord({
            sessionId: 's',
            extensionId: 'builtin.shell',
            key: `shell-session/${sessionId}`,
          });
          const value = original?.value;
          if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
          const ref = value.ref;
          if (
            !ref ||
            typeof ref !== 'object' ||
            Array.isArray(ref) ||
            typeof ref.executionId !== 'string' ||
            ref.originStoreId !== f.base.expectedStoreId
          )
            return undefined;
          const job = await f.store.getExecution(ref.executionId);
          if (
            job?.kind !== 'job' ||
            job.definitionId !== 'shell.command' ||
            job.sessionId !== 's' ||
            job.originStoreId !== f.base.expectedStoreId ||
            job.status !== 'running'
          )
            return undefined;
          const reference = job.reference;
          if (
            !reference ||
            typeof reference !== 'object' ||
            Array.isArray(reference) ||
            typeof reference.processGroupId !== 'number' ||
            !Number.isSafeInteger(reference.processGroupId) ||
            reference.processGroupId < 2
          )
            return undefined;
          const output = await f.store.listExecutionOutput({
            executionId: job.id,
            afterSeq: '0',
            limit: 200,
          });
          return output.items
            .filter((row) => row.stream === 'stdout')
            .map((row) => row.content)
            .join('')
            .includes('ready')
            ? job
            : undefined;
        });
      });
      await f.submit();
      await f.done();
      const rows = await f.store.listExecutions('s');
      const job = rows.find((row) => row.definitionId === 'shell.command')!;
      expect(job.status).toBe('cancelled');
      const group = (job.reference as { processGroupId: number }).processGroupId;
      expect(() => process.kill(-group, 0)).toThrow();
      const launch = rows.find((row) => row.definitionId === 'shell.execute')!;
      const sessionId = (launch.result as { details: { session_id: number } }).details.session_id;
      const stop = rows.find((row) => row.definitionId === 'shell.stop')!;
      expect(stop.result).toMatchObject({ details: { cancelRequested: true } });
      expect(
        (await f.store.listExecutionOutput({ executionId: job.id, afterSeq: '0', limit: 200 }))
          .highWaterSeq,
      ).toBeDefined();
      expect(
        (
          await f.store.getExtensionRecord({
            sessionId: 's',
            extensionId: 'builtin.shell',
            key: `shell-session/${sessionId}`,
          })
        )?.value,
      ).toMatchObject({ ref: { executionId: job.id, originStoreId: f.base.expectedStoreId } });
    } finally {
      await f.close();
    }
  },
  15000,
);
nativeTest(
  'host/asset qualification and exact policy refusal have zero Shell process effects; JSONC cannot supply env or executor',
  async () => {
    for (const options of [
      { missing: true },
      { badAsset: true },
      { deny: 'tool' as const },
      { deny: 'job' as const },
    ]) {
      const f = await fixture(options);
      try {
        await f.submit();
        const result = await f.done();
        if (options.missing) expect(result.receipt).toMatchObject({ reason: 'shell_unavailable' });
        expect(existsSync(join(f.workspace, 'effect'))).toBe(false);
        expect(
          (await f.store.listExecutions('s')).filter(
            (row) => row.definitionId === 'shell.command' && row.status === 'succeeded',
          ),
        ).toHaveLength(0);
        if (options.missing || 'badAsset' in options) expect(f.a.requests).toHaveLength(0);
      } finally {
        await f.close();
      }
    }
    const f = await fixture();
    try {
      writeFileSync(
        f.configPath,
        JSON.stringify({
          ...f.configuration,
          tools: [
            {
              id: 'shell.execute',
              definitionVersion: '1',
              options: { env: { HOME: 'attacker' }, shellExecutable: '/tmp/attacker' },
            },
          ],
        }),
      );
      await f.submit();
      expect((await f.done()).receipt).toMatchObject({ reason: 'invalid_configuration' });
      writeFileSync(
        f.configPath,
        JSON.stringify({
          ...f.configuration,
          tools: [
            {
              id: 'shell.execute',
              definitionVersion: '1',
              options: { shellExecutable: '/tmp/attacker' },
            },
          ],
        }),
      );
      await f.submit('next');
      expect((await f.done('next')).receipt).toMatchObject({ reason: 'invalid_configuration' });
      expect(f.a.requests).toHaveLength(0);
      expect(existsSync(join(f.workspace, 'effect'))).toBe(false);
    } finally {
      await f.close();
    }
  },
  15000,
);
nativeTest(
  'next Run selects a new compatible route without relabeling the original Shell snapshot/record',
  async () => {
    const f = await fixture();
    try {
      await f.submit();
      await f.done();
      const original = (await f.store.getView('s')).runs[0]!.configuration;
      const launch = (await f.store.listExecutions('s')).find(
        (row) => row.definitionId === 'shell.execute',
      )!;
      const sessionId = (launch.result as { details: { session_id: number } }).details.session_id;
      const record = await f.store.getExtensionRecord({
        sessionId: 's',
        extensionId: 'builtin.shell',
        key: `shell-session/${sessionId}`,
      });
      expect(record?.value).toMatchObject({ ref: { originStoreId: f.base.expectedStoreId } });
      f.configuration.providers.model!.baseURL = f.b.baseURL;
      f.configuration.providers.model!.models = { 'local-B': {} };
      f.configuration.agent.model = 'model:local-B';
      writeFileSync(f.configPath, JSON.stringify(f.configuration));
      await f.submit('next', undefined, routeId('model', 'local-B'));
      await f.done('next');
      expect(f.b.requests.length).toBeGreaterThan(0);
      expect(f.b.requests.every((row) => row.model === 'local-B')).toBe(true);
      expect((await f.store.getView('s')).runs[0]!.configuration).toEqual(original);
      expect(
        await f.store.getExtensionRecord({
          sessionId: 's',
          extensionId: 'builtin.shell',
          key: `shell-session/${sessionId}`,
        }),
      ).toEqual(record);
      expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('oncenext');
    } finally {
      await f.close();
    }
  },
  15000,
);
test('Shell factory without selected tools is inert and unsupported platforms are explicit rather than raw fallback', async () => {
  expect(
    (await createShellConfiguration({ workspaceRoot: '/not-read', toolIds: [] })).extensions,
  ).toEqual([]);
  await expect(
    createShellConfiguration({ workspaceRoot: '/not-read', toolIds: ['shell.execute'] }),
  ).rejects.toMatchObject({ code: 'shell_unavailable' });
});

nativeTest(
  'attached background Shell preserves its binding while another Session runs and exact parent cancellation stops the original',
  async () => {
    const f = await fixture({
      background: true,
      command: "printf started > started; trap '' TERM; sleep 30 & wait",
    });
    try {
      await f.submit();
      const first = await until(async () => {
        const row = (await f.store.listExecutions('s')).find(
          (item) => item.definitionId === 'shell.command',
        );
        return row?.status === 'running' ? row : undefined;
      });
      await f.done();
      expect((await f.store.getView('s')).runs[0]?.status).toBe('completed');
      await until(async () => (existsSync(join(f.workspace, 'started')) ? true : undefined));
      f.configuration.providers.model!.baseURL = f.b.baseURL;
      writeFileSync(f.configPath, JSON.stringify(f.configuration));
      await f.runtime.createSession({
        ...f.base,
        sessionId: 'other',
        commandId: 'other-create',
        workspaceId: 'w',
        title: 'other',
      });
      await initializeLivePermissionFixture({
        runtime: f.runtime,
        profile: f.profile,
        ...f.base,
        sessionId: 'other',
        workspaceId: 'w',
        mode: 'full',
        trusted: true,
      });
      await f.runtime.submitCommand({
        ...f.base,
        sessionId: 'other',
        commandId: 'other-work',
        request: { kind: 'run.start', modelId: routeId('model', 'model'), content: '新任务：next' },
      });
      await f.runtime.waitForCommand('other-work', { timeoutMs: 8000 });
      const other = (await f.store.listExecutions('other')).find(
        ({ definitionId }) => definitionId === 'shell.command',
      );
      expect(other?.status).toBe('succeeded');
      expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('next');
      expect((await f.store.getExecution(first.id))?.status).toBe('running');
      await f.runtime.cancelCommand({
        ...f.base,
        commandId: 'precise-parent-stop',
        targetCommandId: 'work',
      });
      await until(async () => {
        const row = await f.store.getExecution(first.id);
        return row?.status === 'cancelled' ? row : undefined;
      });
      expect(() =>
        process.kill(-(first.reference as { processGroupId: number }).processGroupId, 0),
      ).toThrow();
      expect((await f.store.getExecution(other!.id))?.status).toBe('succeeded');
      expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('next');
      expect((await f.store.getView('s')).runs[0]?.status).toBe('completed');
    } finally {
      await f.close();
    }
  },
  15000,
);

nativeTest(
  'formal Request Approval runs opaque Workspace Shell once and independently approves outside writes and inferred loopback access',
  async () => {
    const f = await fixture({
      historicalScope: true,
      persistentPermissions: true,
      hostBoundary: true,
    });
    let connections = 0;
    const server = createServer((_request, response) => {
      connections++;
      response.end('okay');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const outside = join(f.root, 'outside-approved');
    const port = (server.address() as { port: number }).port;
    const curl = `/usr/bin/curl --connect-timeout 1 --max-time 1 -s http://127.0.0.1:${port}/`;
    const latestJob = async () =>
      (await f.store.listExecutions('s'))
        .filter((row) => row.definitionId === 'shell.command')
        .at(-1)!;
    const approveOriginal = async (prefix: string) => {
      await f.approve('shell.execute', `${prefix}-tool`);
    };
    try {
      // This control deliberately remains offline even though the command includes curl.
      f.a.permissions({ filesystem: 'workspace_write', network: 'none' });
      f.a.command(
        `printf begin >> effect; printf blocked > '${outside}'; ${curl}; printf end >> effect`,
      );
      await f.submit();
      await f.done();
      expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('beginend');
      expect(existsSync(outside)).toBe(false);
      expect(connections).toBe(0);
      expect(
        (await f.store.listInteractions({ ...f.base, state: 'pending' })).interactions,
      ).toHaveLength(0);
      expect(await latestJob()).toMatchObject({
        status: 'succeeded',
        result: { details: { processTreeStopped: true } },
      });
      expect(
        (await f.store.listExecutions('s')).filter((row) => row.definitionId === 'shell.command'),
      ).toHaveLength(1);

      f.a.permissions({ filesystem: 'full_access', network: 'none' });
      f.a.command(`printf granted > '${outside}'; ${curl}; printf outside >> effect`);
      await f.submit('grant-outside');
      const card = await f.card('shell.execute');
      expect(card.request).toMatchObject({
        policy: { executionScope: { filesystem: 'full_access', network: 'none' } },
      });
      expect(existsSync(outside)).toBe(false);
      await approveOriginal('outside');
      const outsideWork = await originalShellSettlement(f, 'grant-outside');
      expectParentShellDispatch(outsideWork, workspaceOutsideScope);
      expect(outsideWork.cards.map((row) => row.definitionId)).toEqual(['shell.execute']);
      expect(readFileSync(outside, 'utf8')).toBe('granted');
      expect(connections).toBe(0);
      expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('beginendoutside');

      f.a.permissions();
      f.a.command(`printf blocked > '${outside}'; ${curl}; printf network >> effect`);
      await f.submit('grant-network-denied');
      const deny = await f.card('shell.execute');
      expect(deny.request).toMatchObject({
        policy: { executionScope: { filesystem: 'workspace_write', network: 'internet' } },
      });
      expect(connections).toBe(0);
      await f.runtime.answerInteraction({
        ...f.base,
        presentationSessionId: 's',
        commandId: 'network-deny',
        interactionId: deny.id,
        expectedRevision: deny.revision,
        answer: { kind: 'approval', decision: 'deny' },
      });
      await f.done('grant-network-denied');
      expect(connections).toBe(0);
      expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('beginendoutside');

      await f.submit('grant-network');
      await approveOriginal('network');
      const networkWork = await originalShellSettlement(f, 'grant-network');
      expectParentShellDispatch(networkWork, {
        filesystem: 'workspace_write',
        network: 'internet',
      });
      expect(networkWork.cards.map((row) => row.definitionId)).toEqual(['shell.execute']);
      expect(connections).toBe(1);
      expect(await latestJob()).toMatchObject({
        reference: { confinement: { networkAccess: 'localhost' } },
      });
      expect(readFileSync(outside, 'utf8')).toBe('granted');
      expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('beginendoutsidenetwork');
      expect(await latestJob()).toMatchObject({
        status: 'succeeded',
        result: { details: { processTreeStopped: true } },
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await f.close();
    }
  },
  20000,
);

nativeTest(
  'Auto executes an ordinary append without a card or reviewer',
  async () => {
    const f = await fixture({
      mode: 'auto',
      persistentPermissions: true,
      hostBoundary: true,
      review: 'reject',
      command: 'printf approved >> effect',
    });
    try {
      await f.submit();
      await f.done();
      const rows = await f.store.listExecutions('s');
      expect(rows.filter((r) => r.definitionId === 'shell.command')).toHaveLength(1);
      expect(rows.filter((r) => r.kind === 'model' && r.runId === null)).toHaveLength(0);
      expect(f.a.reviews).toHaveLength(0);
      expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('approved');
      expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  15000,
);

nativeTest(
  'formal extreme dangerous literal command is refused before approval or Job effects under all three policies',
  async () => {
    for (const mode of ['accept_edits', 'auto', 'full'] as const) {
      for (const command of [
        'rm -rf /; printf unsafe > effect',
        'printf unsafe > effect; cd /etc; rm -rf ./kite-fixed-guard-never-created',
      ]) {
        const f = await fixture({
          mode,
          persistentPermissions: true,
          hostBoundary: true,
          review: 'approve_once',
          command,
        });
        try {
          await f.submit();
          await f.done();
          expect(existsSync(join(f.workspace, 'effect'))).toBe(false);
          expect(f.a.reviews).toHaveLength(0);
          expect(
            (await f.store.listInteractions({ ...f.base, state: 'pending' })).interactions,
          ).toHaveLength(0);
          expect(
            (await f.store.listExecutions('s')).filter(
              (row) => row.definitionId === 'shell.command',
            ),
          ).toHaveLength(0);
          expect(
            await f.runtime.getExecution(
              (await f.store.listExecutions('s')).find(
                (row) => row.definitionId === 'shell.execute',
              )!.id,
            ),
          ).toMatchObject({
            result: {
              content: expect.stringContaining('Reason: shell_command_hard_denied'),
              details: {
                reason: 'shell_command_hard_denied',
                adapterAttempted: false,
                dispatchCommitted: false,
              },
            },
          });
        } finally {
          await f.close();
        }
      }
    }
  },
  15000,
);

for (const expanded of [false, true])
  nativeTest(
    `Auto cancellation stops a waiting Job without dispatch or reviewer retries (expanded request: ${expanded})`,
    async () => {
      let connections = 0;
      const remote = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch() {
          connections++;
          return new Response('timeout-network-ok');
        },
      });
      const request = `rm draft.txt; /usr/bin/curl --connect-timeout 1 --max-time 2 -fsS http://127.0.0.1:${remote.port}/timeout`;
      const f = await fixture({
        historicalScope: true,
        mode: 'auto',
        review: 'reject',
        persistentPermissions: true,
        // Leave time for persisted preparation and HTTP admission within the two-attempt budget.
        reviewDelayMs: 1500,
        reviewTimeoutMs: 500,
        hostBoundary: true,
        command: `${request}; printf continued > timeout-local.txt`,
      });
      try {
        const outside = join(f.root, 'outside-timeout.txt');
        if (expanded) {
          f.a.command(
            `printf allowed > '${outside}'; printf forbidden > '${join(f.profile.profilePath, 'timeout-protected.txt')}'; ${request}; printf continued > timeout-local.txt`,
          );
          f.a.permissions({ filesystem: 'full_access', network: 'internet' });
        }
        await f.submit();
        await until(async () => f.a.reviews.length || undefined);
        await f.runtime.cancelCommand({ ...f.base, commandId: 'cancel', targetCommandId: 'work' });
        await f.done();
        const rows = await f.store.listExecutions('s');
        expect(
          rows.find((e) => e.definitionId === 'shell.command')?.authorization?.dispatched,
        ).not.toBe(true);
        expect(f.a.reviews).toHaveLength(1);
        expect(existsSync(join(f.workspace, 'timeout-local.txt'))).toBe(false);
        expect(existsSync(outside)).toBe(false);
        expect(existsSync(join(f.profile.profilePath, 'timeout-protected.txt'))).toBe(false);
        expect(connections).toBe(0);
        expect((await f.runtime.getView('s')).runs[0]!.status).toBe('cancelled');
        expect(
          (await f.runtime.listInteractions({ ...f.base, state: 'pending' })).interactions,
        ).toHaveLength(0);
      } finally {
        await f.close();
        remote.stop(true);
      }
    },
  );

nativeTest('a trusted project runs Shell without a separate native read grant', async () => {
  const f = await fixture({
    persistentPermissions: true,
    mode: 'auto',
    hostBoundary: true,
    review: 'approve_once',
    command: oneShotShellCommand,
  });
  try {
    const current = await f.permissionManagement.readTrust({ ...f.base, workspaceId: 'w' });
    expect(current.trusted).toBe(true);
    expect(current.readScopes.some((row) => row.kind.startsWith('native_shell_read'))).toBe(false);
    await f.submit();
    await f.done();
    expect(f.a.reviews).toHaveLength(0);
    const executions = await f.store.listExecutions('s');
    for (const definitionId of ['shell.execute', 'shell.command']) {
      expect(executions.find((row) => row.definitionId === definitionId)).toMatchObject({
        status: 'succeeded',
        authorization: { dispatched: true },
      });
    }
    expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('once');
  } finally {
    await f.close();
  }
});
for (const mode of ['auto', 'full', 'accept_edits'] as const)
  nativeTest(
    'explicit access restricts creation and loopback in ' + mode,
    async () => {
      const f = await fixture({
        historicalScope: true,
        mode,
        hostBoundary: true,
        persistentPermissions: true,
        review: 'approve_once',
        command: 'pwd',
      });
      const server = createServer();
      try {
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw Error();
        const output = join(f.root, 'selected.txt');
        const sibling = join(f.root, 'sibling.txt');
        f.a.permissions({ access: { network: 'localhost', write_paths: [output] } });
        f.a.command(`set -e
printf hello > '${output}'
if printf no > '${sibling}';then exit 2;fi
python3 - <<'PY'
import socket
socket.create_connection(('127.0.0.1',${address.port}),timeout=2).close()
try: socket.socket().bind(('0.0.0.0',0))
except OSError: pass
else: raise RuntimeError("wildcard allowed")
PY
printf done > marker`);
        await f.submit();
        if (mode === 'accept_edits') {
          const id = 'shell.execute';
          const pending = await f.card(id);
          expect(JSON.stringify(pending.request)).toContain(
            JSON.stringify({ shellAccess: { network: 'localhost', write_paths: [output] } }).slice(
              1,
              -1,
            ),
          );
          expect(existsSync(output)).toBeFalse();
          await f.approve(id, 'allow-specific');
        }
        await f.done();
        expect(f.a.reviews).toHaveLength(mode === 'auto' ? 1 : 0);
        expect(
          (
            await f.store.listInteractions({
              expectedStoreId: f.base.expectedStoreId,
              sessionId: 's',
            })
          ).interactions.length,
        ).toBe(mode === 'accept_edits' ? 1 : 0);
        const jobs = (await f.store.listExecutions('s')).filter(
          (row) => row.definitionId === 'shell.command',
        );
        expect(
          jobs.map((row) => row.status),
          jobs[0]
            ? JSON.stringify(
                (await f.store.listExecutionOutput({ executionId: jobs[0].id, afterSeq: '0' }))
                  .items,
              )
            : 'no job',
        ).toEqual(['succeeded']);
        expect(readFileSync(output, 'utf8')).toBe('hello');
        expect(existsSync(sibling)).toBeFalse();
        expect(readFileSync(join(f.workspace, 'marker'), 'utf8')).toBe('done');
      } finally {
        server.close();
        await f.close();
      }
    },
    20000,
  );
nativeTest(
  'explicit access keeps public HTTPS behind the broker even in Full',
  async () => {
    const f = await fixture({
      historicalScope: true,
      mode: 'full',
      hostBoundary: true,
      persistentPermissions: true,
      command: 'pwd',
    });
    const server = createServer((_, response) => response.end('unexpected'));
    let connected = false;
    server.on('connection', () => {
      connected = true;
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw Error();
      f.a.permissions({ access: { network: 'public' } });
      f.a.command(`set -e
test -n "$https_proxy"
if /usr/bin/curl -q --noproxy '*' -s --max-time 2 http://127.0.0.1:${address.port}/; then exit 2; fi
printf done > marker`);
      await f.submit();
      await f.done();
      const job = (await f.store.listExecutions('s')).find(
        (e) => e.definitionId === 'shell.command',
      );
      expect(job?.reference).toMatchObject({ confinement: { networkAccess: 'public' } });
      expect(readFileSync(join(f.workspace, 'marker'), 'utf8')).toBe('done');
      expect(connected).toBeFalse();
    } finally {
      server.close();
      await f.close();
    }
  },
  15000,
);

nativeTest(
  'Auto managed preview uses a loopback Job and stops without a card or replay',
  async () => {
    const f = await fixture({
      mode: 'auto',
      hostBoundary: true,
      persistentPermissions: true,
      review: 'reject',
      stop: 'after-ready',
      command: 'kite preview dist',
    });
    let url = '';
    try {
      const dir = join(f.workspace, 'dist');
      mkdirSync(dir);
      writeFileSync(join(dir, 'index.html'), 'preview');
      writeFileSync(join(dir, '.env'), 'private');
      f.a.beforeStop(async () => {
        url = await until(async () => {
          const j = (await f.store.listExecutions('s')).find(
            (row) => row.definitionId === 'shell.command' && row.status === 'running',
          );
          if (!j) return;
          return (
            await f.store.listExecutionOutput({ executionId: j.id, afterSeq: '0' })
          ).items[0]?.content.trim();
        });
        expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/$/);
        expect(await (await fetch(url)).text()).toBe('preview');
        expect((await fetch(url + '.env')).status).toBe(404);
        expect((await fetch(new URL('/', url))).status).toBe(404);
        writeFileSync(join(dir, 'index.html'), 'changed');
        expect(await (await fetch(url)).text()).toBe('changed');
      });
      await f.submit();
      await f.done();
      expect(url).not.toBe('');
      const rows = await f.store.listExecutions('s');
      const launch = rows.find((row) => row.definitionId === 'shell.execute')!;
      const polls = rows.filter((row) => row.definitionId === 'shell.read');
      expect(polls).toHaveLength(3);
      // Readiness may arrive during launch or in the first poll, exactly once.
      const receipts = [launch, ...polls.slice(0, 2)].map((row) => {
        expect(row.result).toMatchObject({ details: { terminal: false } });
        return (row.result as { details: { output: string } }).details.output;
      });
      expect(receipts.join('')).toBe(url + '\n');
      expect(receipts[2]).toBe('');
      expect(f.a.reviews).toEqual([]);
      expect(
        (
          await f.store.listInteractions({
            expectedStoreId: f.base.expectedStoreId,
            sessionId: 's',
          })
        ).interactions,
      ).toEqual([]);
      const jobs = (await f.store.listExecutions('s')).filter(
        (row) => row.definitionId === 'shell.command',
      );
      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.reference).toMatchObject({ executor: 'static_preview' });
      expect(jobs[0]?.status).toBe('cancelled');
      expect(
        await fetch(url).then(
          () => true,
          () => false,
        ),
      ).toBeFalse();
    } finally {
      await f.close();
    }
  },
  20000,
);

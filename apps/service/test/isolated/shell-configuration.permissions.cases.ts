import { Database } from 'bun:sqlite';
import { expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import type { JobContext, JobEvent } from '@kite-ai/agent/extensions';
import { createShellConfiguration } from '@kite-ai/agent/permissions/shell';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { routeId } from '../../src/user-configuration';
import {
  childProducerSnapshot,
  expectOriginalChildReport,
  fixture,
  nativeTest,
  permissionSnapshot,
  until,
} from './shell-configuration.fixture';

export function registerPermissionsTests() {
  nativeTest(
    'Auto checks a patch against the active Git index without disturbing an uncommitted draft',
    async () => {
      const f = await fixture({
        mode: 'auto',
        persistentPermissions: true,
        hostBoundary: true,
        review: 'reject',
        command:
          'git apply --check --cached change.patch && echo CHECKED; git status --short; git worktree list --porcelain',
      });
      try {
        const git = (...args: string[]) =>
          execFileSync('/usr/bin/git', args, {
            cwd: f.workspace,
            env: {
              PATH: '/usr/bin:/bin',
              HOME: f.root,
              GIT_CONFIG_NOSYSTEM: '1',
              GIT_CONFIG_GLOBAL: '/dev/null',
            },
            encoding: 'utf8',
          });
        git('init', '-q', '-b', 'main');
        const path = join(f.workspace, 'greeting.txt');
        writeFileSync(path, 'default=hello\ndraft=base\n');
        git('add', '--', 'greeting.txt');
        git(
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=test@example.invalid',
          'commit',
          '-qm',
          'Seed checkout',
        );
        const draft = 'default=hello\ndraft=in progress\n';
        writeFileSync(path, draft);
        writeFileSync(
          join(f.workspace, 'change.patch'),
          '--- a/greeting.txt\n+++ b/greeting.txt\n@@ -1,2 +1,2 @@\n-default=hello\n+default=morning\n draft=base\n',
        );
        await f.submit();
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter(
          (j) => j.definitionId === 'shell.command',
        );
        expect(jobs).toHaveLength(1);
        const output = await f.store.listExecutionOutput({
          executionId: jobs[0]!.id,
          afterSeq: '0',
          limit: 20,
        });
        const text = output.items.map((item) => item.content).join('');
        expect(jobs[0]!.result, text).toMatchObject({
          details: { executionCwd: f.workspace, exitCode: 0 },
        });
        expect(text).toContain('CHECKED');
        expect(text).toContain(' M greeting.txt');
        expect(text).toContain('worktree ' + f.workspace);
        expect(git('show', ':greeting.txt')).toBe('default=hello\ndraft=base\n');
        expect(readFileSync(path, 'utf8')).toBe(draft);
      } finally {
        await f.close();
      }
    },
    20000,
  );

  nativeTest(
    'Auto project build with chained checks includes indirect inputs and preserves parse errors',
    async () => {
      const node = Bun.which('node');
      if (!node) throw Error('node_required');
      const command =
        "node --version && node build.mjs && printf '\\n--- preview ---\\n' && test -f preview.html && cat preview.html && ls -l preview.html";
      for (const valid of [true, false]) {
        const f = await fixture({
          mode: 'auto',
          hostBoundary: true,
          persistentPermissions: true,
          review: 'reject',
          packagePath: dirname(node) + ':/usr/bin:/bin',
          command,
        });
        try {
          const input = valid ? '{"title":"白榆篇"}' : '{"title":"白榆篇",}';
          writeFileSync(join(f.workspace, 'release.json'), input);
          writeFileSync(
            join(f.workspace, 'build.mjs'),
            [
              "import fs from 'node:fs';",
              "const data=fs.readFileSync(new URL('./release.json',import.meta.url),'utf8');",
              'let parsed; try { parsed=JSON.parse(data); } catch { process.exit(4); }',
              "fs.writeFileSync('preview.html','<title>'+parsed.title+'</title>',{flag:'wx'});",
            ].join('\n'),
          );
          await f.submit();
          await f.done();
          const jobs = (await f.store.listExecutions('s')).filter(
            (j) => j.definitionId === 'shell.command',
          );
          expect(jobs).toHaveLength(1);
          const output = await f.store.listExecutionOutput({
            executionId: jobs[0]!.id,
            afterSeq: '0',
            limit: 20,
          });
          expect(jobs[0]?.result, output.items.map((item) => item.content).join('')).toMatchObject({
            details: { exitCode: valid ? 0 : 4, processTreeStopped: true },
          });
          expect(f.a.reviews).toHaveLength(0);
          const target = join(f.workspace, 'preview.html');
          if (valid) expect(readFileSync(target, 'utf8')).toBe('<title>白榆篇</title>');
          else expect(existsSync(target)).toBe(false);
          expect(readFileSync(join(f.workspace, 'release.json'), 'utf8')).toBe(input);
        } finally {
          await f.close();
        }
      }
    },
    30000,
  );

  nativeTest(
    'one authorized native Shell builds and runs an unknown CLI with late-bound input',
    async () => {
      const name = 'tool' + crypto.randomUUID().replaceAll('-', '');
      const f = await fixture({
        mode: 'auto',
        hostBoundary: true,
        persistentPermissions: true,
        ...(process.env.SDKROOT ? { packageEnv: { SDKROOT: process.env.SDKROOT } } : {}),
        command:
          '/usr/bin/clang source.c -o ' +
          name +
          ' && ./' +
          name +
          ' | /usr/bin/tr a-z A-Z > result && test -s result',
      });
      try {
        writeFileSync(
          join(f.workspace, 'source.c'),
          `#include <stdio.h>
int main(void) {
  char file[40],text[40];
  FILE *r=fopen("route","r");
  if(!r || !fgets(file,sizeof(file),r))return 3;
  FILE *data=fopen(file,"r");
  if(!data || !fgets(text,sizeof(text),data))return 4;
  puts(text);
  return 0;
}`,
        );
        writeFileSync(join(f.workspace, 'route'), 'selected.data');
        writeFileSync(join(f.workspace, 'selected.data'), 'native');
        await f.submit();
        await f.runtime.waitForCommand('work', { timeoutMs: 20000 });
        expect(f.a.reviews).toEqual([]);
        expect((await f.store.listInteractions(f.base)).interactions).toHaveLength(0);
        // The foreground wait can return a still-running compiler on a cold host.
        const jobs = await until(async () => {
          const rows = (await f.store.listExecutions('s')).filter(
            (e) => e.definitionId === 'shell.command',
          );
          return rows.some((row) => ['planned', 'dispatching', 'running'].includes(row.status))
            ? undefined
            : rows;
        });
        expect(
          jobs.map((j) => j.status),
          JSON.stringify(
            await f.store.listExecutionOutput({
              executionId: jobs[0]!.id,
              afterSeq: '0',
              limit: 20,
            }),
          ).slice(0, 850),
        ).toEqual(['succeeded']);
        expect(readFileSync(join(f.workspace, 'result'), 'utf8')).toBe('NATIVE\n');
        expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
      } finally {
        await f.close();
      }
    },
    30000,
  );
  nativeTest(
    'Auto preserves compound control flow and publishes at most one selected result',
    async () => {
      const f = await fixture({
        mode: 'auto',
        persistentPermissions: true,
        hostBoundary: true,
        review: 'reject',
        commands: [
          'false || { (cat first | tr a-z A-Z) | tee second; }',
          '(cp first lost && false)',
          '{ cp first extra; cp first another; }',
          '{ cp first tampered; rm first; }',
          '(cat first | tee made) && { cmp first made || exit 2; }',
        ],
      });
      try {
        writeFileSync(join(f.workspace, 'first'), 'sample');
        await f.submit();
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter(
          (j) => j.definitionId === 'shell.command',
        );
        expect(jobs.map((j) => j.status)).toEqual([
          'succeeded',
          'failed',
          'failed',
          'failed',
          'succeeded',
        ]);
        expect(f.a.reviews.map(({ command }) => command)).toEqual([
          '{ cp first tampered; rm first; }',
        ]);
        expect(jobs[3]?.authorization?.dispatched).toBe(false);
        expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
        expect(readFileSync(join(f.workspace, 'second'), 'utf8')).toBe('SAMPLE');
        for (const name of ['first', 'made'])
          expect(readFileSync(join(f.workspace, name), 'utf8')).toBe('sample');
        for (const name of ['lost', 'extra', 'another', 'tampered'])
          expect(existsSync(join(f.workspace, name))).toBeFalse();
      } finally {
        await f.close();
      }
    },
    20000,
  );
  nativeTest(
    'Auto confines literal file operands and publishes only a verified new result',
    async () => {
      const f = await fixture({
        mode: 'auto',
        persistentPermissions: true,
        hostBoundary: true,
        review: 'reject',
        commands: [
          "cp input.txt result.txt && cmp -s input.txt result.txt && printf '%s\\n' '--- verified ---' && cat result.txt",
          'cp input.txt lost.txt && false',
          'cp input.txt wrong.txt && rm input.txt',
          'cat input.txt && printf "%s" missing.txt',
          'cat input.txt missing.txt',
          'cp input.txt out && cmp input.txt out',
        ],
      });
      try {
        writeFileSync(join(f.workspace, 'input.txt'), 'synthetic');
        writeFileSync(join(f.workspace, '.env'), 'private');
        await f.submit();
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter(
          (j) => j.definitionId === 'shell.command',
        );
        expect(
          jobs.map((j) => j.status),
          JSON.stringify(jobs.map((j) => j.result)),
        ).toEqual(['succeeded', 'failed', 'failed', 'succeeded', 'failed', 'succeeded']);
        expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
        expect(readFileSync(join(f.workspace, 'input.txt'), 'utf8')).toBe('synthetic');
        expect(readFileSync(join(f.workspace, 'result.txt'), 'utf8')).toBe('synthetic');
        expect(existsSync(join(f.workspace, 'lost.txt'))).toBeFalse();
        expect(f.a.reviews.map(({ command }) => command)).toEqual([
          'cp input.txt wrong.txt && rm input.txt',
        ]);
        expect(jobs[2]?.authorization?.dispatched).toBe(false);
        expect(existsSync(join(f.workspace, 'wrong.txt'))).toBeFalse();
        expect(existsSync(join(f.workspace, 'missing.txt'))).toBeFalse();
        expect(readFileSync(join(f.workspace, 'out'), 'utf8')).toBe('synthetic');
        const output = await f.store.listExecutionOutput({
          executionId: jobs[0]!.id,
          afterSeq: '0',
        });
        expect(output.items.map((i) => i.content).join('')).toContain('synthetic');
      } finally {
        await f.close();
      }
    },
    20000,
  );

  nativeTest(
    'unavailable workdir reaches the next model without starting a Shell Job',
    async () => {
      const f = await fixture({ mode: 'accept_edits', hostBoundary: true });
      try {
        f.a.workdir('missing-directory');
        f.a.command('printf once >> effect');
        await f.submit();
        await f.done();
        const executions = await f.store.listExecutions('s');
        const tool = executions.find((row) => row.definitionId === 'shell.execute')!;
        expect(tool.authorization?.dispatched).toBe(false);
        expect(tool.result).toMatchObject({
          outcome: 'failed',
          details: {
            code: 'permission_denied',
            reason: 'shell_workdir_unavailable',
            adapterAttempted: false,
          },
        });
        expect(executions.some((row) => row.definitionId === 'shell.command')).toBe(false);
        expect(existsSync(join(f.workspace, 'effect'))).toBe(false);
        const feedback = f.a.requests
          .flatMap(
            (row) => row.messages as { role: string; content: string; tool_call_id?: string }[],
          )
          .find((message) => message.role === 'tool' && message.tool_call_id === tool.callId);
        expect(feedback?.content).toContain('workdir is unavailable');
        expect(feedback?.content).toContain('Omit workdir only if');
        expect(feedback?.content).toContain('This request was not executed');
        expect(feedback?.content).not.toContain('refusal');
        expect(feedback?.content).not.toContain('shell_workdir_unavailable');
      } finally {
        await f.close();
      }
    },
    15000,
  );

  const childSettings = {
    mode: 'full',
    child: true,
    hostBoundary: true,
    persistentPermissions: true,
    fileReads: true,
    review: 'ask_user',
  } as const;
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const jobs = async (f: Fixture, id: string) =>
    (await f.store.listExecutions(id)).filter((e) => e.definitionId === 'shell.command');
  const carrier = async (f: Fixture) =>
    until(
      async () =>
        (await f.store.listExecutions('s')).find((e) => e.childSessionId)?.childSessionId ??
        undefined,
    );
  async function empty(f: Fixture, id: string) {
    const page = await f.runtime.queryOutputFiles({ ...f.base, sessionId: id });
    expect(page.items).toEqual([]);
    expect(page.collections).toEqual([]);
  }
  async function settled(f: Fixture, id: string) {
    await until(async () =>
      (await f.store.listExecutions('s')).find(
        (e) => e.childSessionId === id && e.status === 'succeeded',
      ),
    );
    const report = await until(async () =>
      (await f.store.getView('s')).runs.find((r) => r.originCommandId.startsWith('report-')),
    );
    await f.done(report.originCommandId);
    await expectOriginalChildReport(f, id, f.a.requests.length - 1);
  }
  for (const scenario of [
    'root',
    'child',
    'settled-child',
    'revoked',
    'stage failure',
    'cold',
    'cold cancelled',
  ] as const)
    nativeTest(
      'final ownership ' + scenario,
      async () => {
        const child = scenario !== 'root';
        const f = await fixture({
          ...childSettings,
          child,
          command:
            'printf done >> runs.txt; printf full-delivery > full.txt; printf private > other.txt',
        });
        const link = '[file](full.txt)';
        try {
          f.a.reply(child ? 'Working' : link, link, scenario === 'child' ? 'Done' : link);
          const stage = f.artifacts.stageFinalFile.bind(f.artifacts);
          let stages = 0;
          f.artifacts.stageFinalFile = async (input) => {
            const ref = await stage(input);
            stages++;
            if (scenario === 'revoked') {
              const trust = await f.permissionManagement.readTrust({ ...f.base, workspaceId: 'w' });
              await f.permissionManagement.setTrust({
                ...f.base,
                workspaceId: 'w',
                commandId: 'revoke',
                trusted: false,
                canonicalIdentity: trust.canonicalIdentity,
                externalReadScopeDigest: trust.externalReadScopeDigest,
                ifRevision: trust.revision,
              });
            }
            if (scenario === 'stage failure') throw Error('fixture storage failure');
            if (scenario === 'cold cancelled') {
              const report = (await f.store.getView('s')).runs.find((r) =>
                r.originCommandId.startsWith('report-'),
              )!;
              await f.runtime.cancelCommand({
                ...f.base,
                commandId: 'stop-report',
                targetCommandId: report.originCommandId,
              });
            }
            return ref;
          };
          await f.submit();
          await f.done();
          const id = child ? await carrier(f) : 's';
          if (child) {
            if (scenario === 'cold cancelled' || scenario === 'stage failure') {
              const report = await until(async () =>
                (await f.store.getView('s')).runs.find((r) =>
                  r.originCommandId.startsWith('report-'),
                ),
              );
              await f.done(report.originCommandId);
              expect((await f.store.getRun(report.id))?.status).toBe(
                scenario === 'cold cancelled' ? 'cancelled' : 'failed',
              );
            } else await settled(f, id);
            await empty(f, id);
          }
          expect(stages).toBe(scenario === 'child' ? 0 : 1);
          expect(await jobs(f, id)).toMatchObject([
            {
              status: 'succeeded',
              authorization: { dispatched: true },
              result: { details: { processTreeStopped: true } },
            },
          ]);
          expect(f.a.reviews).toEqual([]);
          expect((await f.runtime.listInteractions(f.base)).interactions).toEqual([]);
          const count = f.a.requests.length;
          const before = await childProducerSnapshot(f, id);
          await f.submit();
          await f.done();
          expect(await childProducerSnapshot(f, id)).toEqual(before);
          expect(f.a.requests.length).toBe(count);
          expect(readFileSync(join(f.workspace, 'runs.txt'), 'utf8')).toBe('done');
          if (['revoked', 'child', 'stage failure', 'cold cancelled'].includes(scenario)) {
            await empty(f, 's');
            const db = new Database(f.profile.databasePath, { readonly: true });
            try {
              expect(db.query("SELECT id FROM blob_ref WHERE id LIKE 'reply-%'").all()).toEqual([]);
            } finally {
              db.close();
            }
          } else {
            const page = await f.runtime.queryOutputFiles(f.base);
            expect(page.items.map((i) => i.name)).toEqual(['full.txt']);
            const target = page.items[0]!;
            const record = await f.runtime.resolveOutputFile({ ...f.base, target });
            expect(record.reference.scope).toEqual({ kind: 'session', id: 's' });
            expect(await f.runtime.getExecution(record.sourceExecutionId)).toMatchObject({
              kind: 'model',
              sessionId: 's',
              runId: target.ownerRunId,
            });
            if (child)
              expect(
                await f.runtime.resolveOutputFile({ ...f.base, sessionId: id, target }).then(
                  () => false,
                  () => true,
                ),
              ).toBe(true);
            writeFileSync(join(f.workspace, 'full.txt'), 'changed');
            const bytes = await f.runtime.readArtifact({
              ...f.base,
              refId: record.reference.id,
              scope: record.reference.scope,
            });
            expect(Buffer.from(bytes.content).toString()).toBe('full-delivery');
          }
          if (scenario.startsWith('cold')) {
            await f.runtime.close();
            await f.artifacts.close();
            const store = await openSqliteStore({
              dataRoot: f.profile.dataRoot,
              profile: f.profile.profile,
            });
            const artifacts = createArtifactStore({ profile: f.profile, store });
            const host = f.createHost();
            const runtime = createRuntime({
              ...host,
              store,
              artifacts,
              permissions: host.permissions!,
            });
            host.permissionManagement!(runtime);
            try {
              await runtime.submitCommand({
                ...f.base,
                commandId: 'work',
                request: {
                  kind: 'run.start',
                  content: '新任务：work',
                  modelId: routeId('model', 'model'),
                },
              });
              await runtime.waitForCommand('work', { timeoutMs: 5000 });
              expect((await runtime.queryOutputFiles(f.base)).items.map((i) => i.name)).toEqual(
                scenario === 'cold' ? ['full.txt'] : [],
              );
              expect((await runtime.queryOutputFiles({ ...f.base, sessionId: id })).items).toEqual(
                [],
              );
              expect(f.a.requests.length).toBe(count);
              expect(readFileSync(join(f.workspace, 'runs.txt'), 'utf8')).toBe('done');
            } finally {
              await runtime.close();
              await artifacts.close();
            }
          }
        } finally {
          await f.close();
        }
      },
      25000,
    );

  for (const stopChild of [true, false])
    nativeTest(
      'cancel live child via ' + (stopChild ? 'child' : 'root'),
      async () => {
        const f = await fixture({
          ...childSettings,
          command: 'printf partial >> report.txt; sleep 30; printf late >> report.txt',
        });
        try {
          f.a.reply('Working', '[child](report.txt)', 'Stopped');
          await f.submit();
          await f.done();
          const id = await carrier(f);
          const path = join(f.workspace, 'report.txt');
          await until(async () => existsSync(path) || undefined);
          await f.runtime.cancelSession({
            ...f.base,
            sessionId: stopChild ? id : 's',
            commandId: 'stop-child',
            includeBackground: true,
          });
          await until(async () => (await jobs(f, id)).find((j) => j.status === 'cancelled'));
          await f.submit();
          await f.done();
          expect(await jobs(f, id)).toHaveLength(1);
          expect(readFileSync(path, 'utf8')).toBe('partial');
          await empty(f, 's');
          await empty(f, id);
        } finally {
          await f.close();
        }
      },
      20000,
    );

  for (const cancelOne of [false, true])
    nativeTest(
      'two live children keep same-named files and process outputs separate, cancel one: ' +
        cancelOne,
      async () => {
        const f = await fixture({
          ...childSettings,
          childCount: 2,
          command:
            'mkdir "$$"; printf "%s" "$$" > "$$/report.txt"; printf "%s" "$$"; while test ! -e release; do sleep 0.1; done',
        });
        try {
          f.a.reply('Done', '[report](report.txt)');
          await f.submit();
          await f.done();
          const ids = await until(async () => {
            const ids = (await f.store.listExecutions('s')).flatMap((e) =>
              e.childSessionId ? [e.childSessionId] : [],
            );
            return ids.length === 2 &&
              readdirSync(f.workspace).filter((n) => existsSync(join(f.workspace, n, 'report.txt')))
                .length === 2
              ? ids
              : undefined;
          });
          expect(new Set(ids).size).toBe(2);
          for (const id of ids) expect((await jobs(f, id))[0]?.status).toBe('running');
          if (cancelOne) {
            await f.runtime.cancelSession({
              ...f.base,
              sessionId: ids[0]!,
              commandId: 'stop-first',
              includeBackground: true,
            });
            await until(async () => (await jobs(f, ids[0]!)).find((j) => j.status === 'cancelled'));
            expect((await jobs(f, ids[1]!))[0]?.status).toBe('running');
          }
          writeFileSync(join(f.workspace, 'release'), 'ok');
          const values = new Set<string>();
          for (const id of ids) {
            const job = await until(async () =>
              (await jobs(f, id)).find(
                (e) => e.status === (cancelOne && id === ids[0] ? 'cancelled' : 'succeeded'),
              ),
            );
            const output = await f.store.listExecutionOutput({
              executionId: job.id,
              afterSeq: '0',
              limit: 20,
            });
            const pid = output.items.map((i) => i.content).join('');
            expect(pid).toMatch(/^\d+$/);
            expect(readFileSync(join(f.workspace, pid, 'report.txt'), 'utf8')).toBe(pid);
            values.add(pid);
            await empty(f, id);
          }
          expect(values.size).toBe(2);
          await empty(f, 's');
        } finally {
          await f.close();
        }
      },
      20000,
    );

  for (const mode of ['full', 'accept_edits', 'auto'] as const)
    nativeTest(
      `explicit workdir selects the actual supervised process directory and leaves Session cwd fixed: ${mode}`,
      async () => {
        const f = await fixture({
          historicalScope: true,
          mode,
          hostBoundary: true,
          review: 'approve_once',
        });
        const nested = join(f.workspace, 'nested'),
          outside = join(f.root, 'outside');
        mkdirSync(nested);
        mkdirSync(outside);
        const observations: { executionId: string; definitionId: string; policy: unknown }[] = [];
        async function perform(id: string) {
          await f.submit(id);
          let done = false;
          const terminal = f.done(id).finally(() => {
            done = true;
          });
          while (!done) {
            const cards = (await f.store.listInteractions({ ...f.base, state: 'pending' }))
              .interactions;
            for (const card of cards) {
              expect(
                observations.some((previous) => previous.executionId === card.executionId),
              ).toBe(false);
              observations.push({
                executionId: card.executionId,
                definitionId: card.definitionId,
                policy: card.request,
              });
              await f.runtime.answerInteraction({
                ...f.base,
                presentationSessionId: 's',
                commandId: `answer-${card.id}`,
                interactionId: card.id,
                expectedRevision: card.revision,
                answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
              });
            }
            if (!done) await Bun.sleep(5);
          }
          await terminal;
          const rows = await f.store.listExecutions('s');
          const job = rows.filter((row) => row.definitionId === 'shell.command').at(-1)!;
          expect(job.status).toBe('succeeded');
          return job;
        }
        try {
          f.a.workdir('nested');
          f.a.command('printf once >> marker; pwd');
          const first = await perform('work');
          expect(readFileSync(join(nested, 'marker'), 'utf8')).toBe('once');
          expect(existsSync(join(f.workspace, 'marker'))).toBe(false);
          expect(first.input).toMatchObject({ workdir: 'nested' });
          f.a.workdir(outside);
          f.a.permissions({ filesystem: 'full_access', network: 'none' });
          await perform('grant-outside');
          expect(readFileSync(join(outside, 'marker'), 'utf8')).toBe('once');
          f.a.workdir(undefined);
          f.a.permissions(undefined);
          f.a.command('pwd');
          const last = await perform('next');
          const output = await f.store.listExecutionOutput({ ...f.base, executionId: last.id });
          expect(output.items.map((item) => item.content).join('')).toContain(f.workspace);
          expect(last.input).not.toHaveProperty('workdir');
          expect((await f.runtime.getWorkspace('w'))?.rootUri).toBe(
            pathToFileURL(f.workspace).href,
          );
          expect(
            (await f.store.listInteractions({ ...f.base, state: 'pending' })).interactions,
          ).toHaveLength(0);
        } finally {
          await f.close();
        }
      },
      30000,
    );
  nativeTest(
    'an invalid optional Codex path does not block an ordinary manual Provider Run or its actual Host Shell',
    async () => {
      for (const codexHome of ['relative', 'empty', 'nul'] as const) {
        const f = await fixture({
          hostBoundary: true,
          codexHome,
          command: 'printf manual-provider-shell > effect',
        });
        try {
          await f.submit();
          expect((await f.done()).status).toBe('applied');
          expect((await f.store.getView('s')).runs.at(-1)?.status).toBe('completed');
          expect(
            (await f.store.listExecutions('s')).find((row) => row.definitionId === 'shell.command'),
          ).toMatchObject({
            status: 'succeeded',
            result: { details: { processTreeStopped: true } },
          });
          expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('manual-provider-shell');
          expect(existsSync(f.codexHome)).toBe(false);
        } finally {
          await f.close();
        }
      }
    },
    20000,
  );
  nativeTest(
    'default Full Host Shell can read and write a synthetic Codex file after its absent Home appears',
    async () => {
      const f = await fixture({
        hostBoundary: true,
        codexHome: 'missing',
        command: 'printf ordinary',
      });
      try {
        await f.submit('work');
        const first = await f.done('work');
        expect(first.status).toBe('applied');
        expect(await f.runtime.getRun((first.receipt as { runId: string }).runId)).toMatchObject({
          status: 'completed',
          reason: null,
        });
        privateDirectory(f.codexHome);
        const auth = join(f.codexHome, 'auth.json');
        writeFileSync(auth, 'SYNTHETIC_PRIVATE_AUTH_MATERIAL', { mode: 0o600 });
        f.a.command(
          `if /bin/cat '${auth}' 2>/dev/null; then printf leaked; else printf read-denied; fi; if (printf stolen > '${auth}') 2>/dev/null; then printf wrote; else printf write-denied; fi; printf ordinary`,
        );
        await f.submit('next');
        const next = await f.done('next');
        expect(next.status).toBe('applied');
        expect(await f.runtime.getRun((next.receipt as { runId: string }).runId)).toMatchObject({
          status: 'completed',
          reason: null,
        });
        const executions = await f.store.listExecutions('s');
        expect(executions.filter((execution) => execution.kind === 'model').length).toBeGreaterThan(
          1,
        );
        const jobs = executions.filter((execution) => execution.definitionId === 'shell.command');
        expect(jobs).toHaveLength(2);
        expect(jobs.map((execution) => execution.status)).toEqual(['succeeded', 'succeeded']);
        const output = await f.store.listExecutionOutput({
          executionId: jobs[1]!.id,
          afterSeq: '0',
          limit: 200,
        });
        expect(
          output.items
            .filter((row) => row.stream === 'stdout')
            .map((row) => row.content)
            .join(''),
        ).toBe('SYNTHETIC_PRIVATE_AUTH_MATERIALleakedwroteordinary');
        expect(readFileSync(auth, 'utf8')).toBe('stolen');
      } finally {
        await f.close();
      }
    },
    30000,
  );
  nativeTest(
    'default delegated Shell caps Full at workspace and retains unattended Auto',
    async () => {
      const f = await fixture({
        hostBoundary: true,
        persistentPermissions: true,
        child: true,
        review: 'approve_once',
      });
      const outside = join(f.root, 'child-outside-effect');
      const dispatch = f.store.markDispatching.bind(f.store);
      const snapshots: unknown[] = [];
      f.store.markDispatching = async (input) => {
        const result = await dispatch(input);
        if ((await f.store.getExecution(input.executionId))?.definitionId === 'shell.command')
          snapshots.push(structuredClone(input.authorization.snapshot));
        return result;
      };
      const setMode = async (mode: 'full' | 'auto', commandId: string) => {
        const current = await f.permissionManagement.readMode(f.base);
        await f.permissionManagement.setMode({
          ...f.base,
          mode,
          commandId,
          ifRevision: current.revision,
          ifDefaultRevision: current.defaultRevision,
          makeDefault: true,
        });
      };
      const childJob = (commandId: string) =>
        until(async () => {
          const child = (await f.store.listExecutions('s'))
            .filter(
              (row) =>
                row.rootWorkCommandId === commandId &&
                row.childSessionId &&
                row.definitionId === 'agent/general',
            )
            .at(-1);
          if (!child?.childSessionId) return undefined;
          const job = (await f.store.listExecutions(child.childSessionId)).find(
            (row) => row.definitionId === 'shell.command',
          );
          return job && !['planned', 'dispatching', 'running'].includes(job.status)
            ? job
            : undefined;
        });
      try {
        await setMode('full', 'child-full');
        f.a.command(`printf full > '${outside}'; printf full >> effect`);
        await f.submit();
        expect((await f.done()).status).toBe('applied');
        expect(await childJob('work')).toMatchObject({
          status: 'succeeded',
          result: { details: { processTreeStopped: true } },
        });
        expect(existsSync(outside)).toBe(false);
        expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('full');
        await setMode('auto', 'child-auto');
        f.a.command(`printf denied > '${outside}'; printf auto >> effect`);
        await f.submit('grant-child');
        expect((await f.done('grant-child')).status).toBe('applied');
        const approvedJob = await childJob('grant-child');
        expect(approvedJob).toMatchObject({
          status: 'succeeded',
          authorization: { dispatched: true },
          result: { details: { processTreeStopped: true } },
        });
        expect(approvedJob.sessionId).not.toBe('s');
        expect(
          (await f.store.listInteractions({ ...f.base, sessionId: approvedJob.sessionId }))
            .interactions,
        ).toHaveLength(0);
        expect(
          (await f.store.listExecutions('s')).filter(
            (row) =>
              row.rootWorkCommandId === 'grant-child' &&
              ['task.spawn', 'agent/general'].includes(row.definitionId),
          ),
        ).toEqual([
          expect.objectContaining({
            definitionId: 'task.spawn',
            authorization: {
              dispatched: true,
              check: expect.objectContaining({
                decision: 'approve_once',
                status: 'succeeded',
              }),
            },
          }),
          expect.objectContaining({
            definitionId: 'agent/general',
            authorization: { dispatched: true },
          }),
        ]);
        expect(f.a.reviews).toHaveLength(0);
        expect(existsSync(outside)).toBe(false);
        expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('fullauto');
        expect(snapshots.map(permissionSnapshot)).toEqual(
          ['full', 'auto'].map((mode) => {
            const leaf = expect.objectContaining({
              namespace: 'builtin.permissions',
              version: '1',
              data: expect.objectContaining({ mode, workspaceTrust: true }),
            });
            const intersection = (parent: unknown, child: unknown) => ({
              namespace: 'agent.permission-intersection',
              version: '1',
              data: {
                policies: [
                  expect.objectContaining({
                    scope: 'parent',
                    allowed: true,
                    snapshot: parent,
                  }),
                  expect.objectContaining({
                    scope: 'child',
                    allowed: true,
                    snapshot: child,
                  }),
                ],
              },
            });
            const child = expect.objectContaining({
              namespace: 'builtin.permissions',
              version: '1',
              data: expect.objectContaining({
                mode: mode === 'full' ? 'accept_edits' : mode,
                workspaceTrust: true,
              }),
            });
            return intersection(intersection(leaf, child), child);
          }),
        );
        await until(async () => {
          const view = await f.store.getView('s');
          const carrier = view.executions.find(
            (execution) =>
              execution.definitionId === 'agent/general' &&
              execution.rootWorkCommandId === 'grant-child',
          );
          if (carrier?.status !== 'succeeded' || view.runs.some((run) => run.isActive))
            return undefined;
          const childRows = await f.store.listExecutions(carrier.childSessionId!);
          if (childRows.some((row) => ['planned', 'dispatching', 'running'].includes(row.status)))
            return undefined;
          // A settled carrier can still be publishing the receipt for its deferred mailbox report.
          const { items } = await f.store.listAgentMessages(f.base);
          const mail = items.find(
            (item) =>
              item.kind === 'result' &&
              item.result.executionId === carrier.id &&
              item.result.resultRevision === carrier.resultRevision,
          );
          const report = mail && (await f.store.getCommand(mail.id));
          const receipt = report?.receipt as { outcome?: string } | undefined;
          return report &&
            (report.status !== 'accepted' || receipt?.outcome === 'report_deferred') &&
            !f.runtime.getLifecycleState().busy
            ? true
            : undefined;
        });
        const requests = f.a.requests.length;
        const cursor = (await f.store.getMetadata()).lastChangeCursor;
        const original = (await f.store.getCommand('grant-child'))!;
        expect(await f.submit('grant-child')).toEqual(original);
        await f.runtime.getView('s');
        expect(f.a.requests).toHaveLength(requests);
        const observed = await f.store.getChanges({ after: cursor });
        expect({ cursor: observed.metadata.lastChangeCursor, changes: observed.events }).toEqual({
          cursor,
          changes: [],
        });
        expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('fullauto');
      } finally {
        await f.close();
      }
    },
    30000,
  );
  nativeTest(
    'host Job applies the stricter nested AND scope and rejects missing or unknown policy leaves before effects',
    async () => {
      const f = await fixture({ hostBoundary: true });
      const outside = join(f.root, 'nested-outside-effect');
      let acceptedCommandDigest: string | undefined;
      const leaf = (mode: 'full' | 'accept_edits') => ({
        namespace: 'builtin.permissions',
        version: '1',
        data: {
          mode,
          workspaceTrust: true,
          capability: {
            kind: 'job',
            definitionId: 'shell.command',
            definitionVersion: '1',
            hardAllowed: true,
            ...(acceptedCommandDigest ? { commandDigest: acceptedCommandDigest } : {}),
          },
        },
      });
      const intersect = (
        snapshots: NonNullable<JobContext['dispatchAuthorization']>['snapshot'][],
      ) => ({
        namespace: 'agent.permission-intersection',
        version: '1',
        data: {
          policies: snapshots.map((snapshot, index) => ({
            scope: index ? 'child' : 'parent',
            revision: `owned-${index}`,
            allowed: false,
            snapshot: snapshot ?? null,
          })),
        },
      });
      try {
        const configuration = await createShellConfiguration({
          workspaceRoot: f.workspace,
          toolIds: ['shell.execute'],
          options: {
            platform: 'darwin',
            configurationId: 'nested-scope-test',
            env: { PATH: '/usr/bin:/bin' },
            supervisorPath: join(f.root, 'assets/shell-supervisor.js'),
            bunExecutable: process.execPath,
            shellExecutable: '/bin/sh',
            graceMs: 20,
            host: {
              controlBase: join(f.root, 'control'),
              protectedRoots: [f.profile.dataRoot, join(f.root, 'control')],
              readonlyAssets: [join(f.root, 'assets')],
              runtimeReadOnlyRoots: [dirname(process.execPath)],
            },
          },
        });
        const command = `printf denied > '${outside}'; printf workspace > effect`;
        acceptedCommandDigest = await configuration.commandDigest({
          kind: 'job',
          sessionId: 'adapter-test',
          runId: null,
          executionId: 'owned-nested',
          definitionId: 'shell.command',
          definitionVersion: '1',
          input: { command },
          signal: new AbortController().signal,
        });
        const job = configuration.extensions[0]!.jobs![0]!;
        const context: JobContext = {
          sessionId: 'adapter-test',
          executionId: 'owned-nested',
          signal: new AbortController().signal,
          dispatchAuthorization: {
            revision: 'owned-final-acceptance',
            snapshot: intersect([intersect([leaf('full')]), leaf('accept_edits')]),
          },
        };
        const handle = await job.start({ command }, context);
        const events: JobEvent[] = [];
        try {
          for await (const event of job.observe(handle)) events.push(event);
        } finally {
          await job.dispose(handle);
        }
        expect(events.find((event) => event.type === 'terminal')).toMatchObject({
          supervision: 'ended',
          result: { outcome: 'succeeded', details: { processTreeStopped: true } },
        });
        expect(existsSync(outside)).toBe(false);
        expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('workspace');
        for (const snapshot of [
          undefined,
          intersect([leaf('full'), undefined]),
          { ...leaf('full'), namespace: 'unknown-policy' },
        ]) {
          await expect(
            job.start(
              { command: 'printf bypass >> effect' },
              {
                ...context,
                dispatchAuthorization: {
                  revision: 'owned-final-acceptance',
                  ...(snapshot ? { snapshot } : {}),
                },
              },
            ),
          ).rejects.toThrow('shell_dispatch_scope_unavailable');
        }
        expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('workspace');
      } finally {
        await f.close();
      }
    },
    15000,
  );
  nativeTest(
    'host Shell uses the final accepted persistent permission snapshot for Full and automatic Workspace scopes',
    async () => {
      const f = await fixture({
        hostBoundary: true,
        persistentPermissions: true,
        background: true,
        review: 'approve_once',
      });
      const outside = join(f.root, 'outside-effect');
      const dispatch = f.store.markDispatching.bind(f.store);
      const snapshots: unknown[] = [];
      f.store.markDispatching = async (input) => {
        const result = await dispatch(input);
        if ((await f.store.getExecution(input.executionId))?.definitionId === 'shell.command')
          snapshots.push(structuredClone(input.authorization.snapshot));
        return result;
      };
      const setMode = async (mode: 'full' | 'auto', commandId: string) => {
        const current = await f.permissionManagement.readMode(f.base);
        await f.permissionManagement.setMode({
          ...f.base,
          mode,
          commandId,
          ifRevision: current.revision,
          ifDefaultRevision: current.defaultRevision,
          makeDefault: false,
        });
      };
      const finishedJob = () =>
        until(async () => {
          const jobs = (await f.store.listExecutions('s')).filter(
            (row) => row.definitionId === 'shell.command',
          );
          const job = jobs.at(-1);
          return job && !['planned', 'dispatching', 'running'].includes(job.status)
            ? job
            : undefined;
        });
      let failure: unknown;
      let cleanupFailure: unknown;
      try {
        await setMode('full', 'host-full');
        f.a.command(`printf full > '${outside}'`);
        await f.submit();
        await f.done();
        expect(await finishedJob()).toMatchObject({
          status: 'succeeded',
          result: { details: { processTreeStopped: true } },
        });
        expect(readFileSync(outside, 'utf8')).toBe('full');
        await setMode('auto', 'host-auto');
        f.a.command(`printf denied > '${outside}'; printf workspace >> effect`);
        await f.submit('grant-workspace');
        await f.done('grant-workspace');
        expect((await f.store.listInteractions(f.base)).interactions).toHaveLength(0);
        const job = await finishedJob();
        expect(job).toMatchObject({
          status: 'succeeded',
          authorization: { dispatched: true },
          result: { details: { processTreeStopped: true } },
        });
        expect(f.a.reviews).toHaveLength(0);
        expect(readFileSync(outside, 'utf8')).toBe('full');
        expect(readFileSync(join(f.workspace, 'effect'), 'utf8')).toBe('workspace');
        expect(snapshots.map(permissionSnapshot)).toEqual([
          expect.objectContaining({
            namespace: 'builtin.permissions',
            version: '1',
            data: expect.objectContaining({ mode: 'full', workspaceTrust: true }),
          }),
          expect.objectContaining({
            namespace: 'builtin.permissions',
            version: '1',
            data: expect.objectContaining({ mode: 'auto', workspaceTrust: true }),
          }),
        ]);
      } catch (error) {
        failure = error;
        console.error(
          JSON.stringify({
            caseId: 'host_shell_persistent_permission_failure',
            root: f.root,
            executions: await f.store.listExecutions('s'),
          }),
        );
      } finally {
        try {
          await f.close();
        } catch (cleanupError) {
          cleanupFailure = cleanupError;
        }
      }
      if (failure && cleanupFailure)
        throw new AggregateError([failure, cleanupFailure], 'host_shell_test_failed');
      if (failure) throw failure;
      if (cleanupFailure) throw cleanupFailure;
    },
    20000,
  );
  nativeTest(
    'macOS Auto Shell blocks localhost listeners both offline and under the approved public proxy',
    async () => {
      const script = `const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>new Response('ready')});try{console.log(await (await fetch(server.url)).text());}finally{server.stop(true);}`;
      const f = await fixture({
        historicalScope: true,
        command: `"${process.execPath}" -e "${script}"`,
        hostBoundary: true,
        persistentPermissions: true,
        mode: 'auto',
        review: 'approve_once',
      });
      try {
        await f.submit();
        await f.done();
        const jobs = () =>
          f.store
            .listExecutions('s')
            .then((rows) => rows.filter((row) => row.definitionId === 'shell.command'));
        const [offline] = await jobs();
        expect(offline).toMatchObject({
          status: 'failed',
          reference: { confinement: { filesystem: 'workspace_write', network: 'none' } },
          result: { details: { processTreeStopped: true } },
        });
        const modelFeedback = f.a.requests.flatMap((row) =>
          (row.messages as { role: string; content: string }[])
            .filter((message) => message.role === 'tool')
            .map((message) => JSON.parse(message.content)),
        );
        expect(modelFeedback.find((result) => result.status === 'failed')).toMatchObject({
          status: 'failed',
          terminal: true,
          guidance: expect.stringContaining(
            'This scope blocks localhost connections and listeners.',
          ),
        });
        const rawOutput = await f.store.listExecutionOutput({
          executionId: offline!.id,
          afterSeq: '0',
          limit: 50,
        });
        expect(rawOutput.items.map((item) => item.content).join('')).toContain('listen');

        f.a.permissions({ filesystem: 'workspace_write', network: 'internet' });
        await f.submit('grant-loopback');
        await f.done('grant-loopback');
        const [original, approved] = await jobs();
        expect(original).toEqual(offline);
        expect(approved).toMatchObject({
          status: 'failed',
          reference: { confinement: { filesystem: 'workspace_write', network: 'internet' } },
          result: { details: { processTreeStopped: true } },
        });
        const approvedOutput = await f.store.listExecutionOutput({
          executionId: approved!.id,
          afterSeq: '0',
          limit: 50,
        });
        expect(approvedOutput.items.map((item) => item.content).join('')).toContain('listen');
      } finally {
        await f.close();
      }
    },
    20_000,
  );
  nativeTest(
    'retired Shell gui arguments never start a Job or request consent in any mode',
    async () => {
      const f = await fixture({
        hostBoundary: true,
        macosGui: true,
        persistentPermissions: true,
        mode: 'full',
        review: 'approve_once',
        command: 'printf unexpected > gui-effect',
      });
      try {
        for (const [mode, commandId, gui] of [
          ['auto', 'grant-auto', 'Electron'],
          ['full', 'grant-full', 'Electron'],
          ['accept_edits', 'grant-edits', 'Electron'],
        ] as const) {
          f.a.permissions({ filesystem: 'full_access', network: 'internet', gui });
          const current = await f.permissionManagement.readMode(f.base);
          if (current.mode !== mode)
            await f.permissionManagement.setMode({
              ...f.base,
              commandId: `mode-${mode}`,
              mode,
              ifRevision: current.revision,
              ifDefaultRevision: current.defaultRevision,
              makeDefault: false,
            });
          await f.submit(commandId);
          await f.done(commandId);
          expect((await f.store.listInteractions(f.base)).interactions).toHaveLength(0);
          expect(
            (await f.store.listExecutions('s')).filter((e) => e.definitionId === 'shell.command'),
          ).toHaveLength(0);
        }
        expect(f.a.reviews).toHaveLength(0);
        expect(existsSync(join(f.workspace, 'gui-effect'))).toBe(false);
      } finally {
        await f.close();
      }
    },
    25_000,
  );
}

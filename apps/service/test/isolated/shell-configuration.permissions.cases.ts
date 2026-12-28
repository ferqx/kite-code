import { Database } from 'bun:sqlite';
import { expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import type { JobContext, JobEvent } from '@kite-ai/agent/extensions';
import { createShellConfiguration } from '@kite-ai/agent/permissions/shell';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { SqliteOperations } from '../../../../packages/agent/src/storage/sqlite/operations';
import { isOutputCollectionCommand } from '../../../../packages/agent/src/storage/sqlite/output-collection';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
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
          JSON.stringify(jobs.map((j) => j.result)),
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

  for (const scenario of ['root', 'child', 'settled-child'] as const) {
    const child = scenario !== 'root';
    nativeTest(
      `fresh Full ${scenario} Shell delivers its own immutable attachment without approval or review`,
      async () => {
        const f = await fixture({
          mode: 'full',
          hostBoundary: true,
          persistentPermissions: true,
          child,
          delayCollection: scenario === 'settled-child',
          review: 'ask_user',
          command:
            'printf not-an-attachment > workspace-only.txt; printf full-delivery > "$KITE_OUTPUT_DIR/full.txt"; printf full-done',
        });
        try {
          await f.submit();
          await f.done();
          const sessionId = child
            ? await until(async () => {
                const carrier = (await f.store.listExecutions('s')).find(
                  (row) => row.childSessionId,
                );
                return carrier?.status === 'succeeded' ? carrier.childSessionId! : undefined;
              })
            : 's';
          const scope = { ...f.base, sessionId };
          f.releaseCollection();
          const page = await until(async () => {
            const page = await f.runtime.queryOutputFiles(scope);
            return page.items.length === 1 && page.collections[0]?.state === 'ready'
              ? page
              : undefined;
          });
          expect(page.items[0]?.name).toBe('full.txt');
          const record = await f.runtime.resolveOutputFile({ ...scope, target: page.items[0]! });
          const read = await f.runtime.readArtifact({
            ...scope,
            refId: record.reference.id,
            scope: record.reference.scope,
          });
          expect(new TextDecoder().decode(read.content)).toBe('full-delivery');
          expect(f.a.reviews).toEqual([]);
          expect((await f.runtime.listInteractions(f.base)).interactions).toEqual([]);
          const jobs = (await f.store.listExecutions(sessionId)).filter(
            (row) => row.definitionId === 'shell.command',
          );
          expect(jobs).toHaveLength(1);
          expect(jobs[0]).toMatchObject({
            status: 'succeeded',
            authorization: { dispatched: true },
            result: { details: { processTreeStopped: true } },
          });
          expect(jobs[0]?.authorization?.human).toBeUndefined();
          expect(jobs[0]?.authorization?.check).toBeUndefined();
          expect(page.items[0]?.sessionId).toBe(sessionId);
          expect(record.sourceRunId).toBe(page.items[0]!.ownerRunId);
          expect(record.sourceExecutionId).toBe(jobs[0]!.id);
          expect(record.reference.scope).toEqual({ kind: 'session', id: sessionId });
          if (child) {
            expect((await f.runtime.queryOutputFiles(f.base)).items).toEqual([]);
            const wrongScope = await f.runtime
              .resolveOutputFile({ ...f.base, target: page.items[0]! })
              .then(
                () => null,
                (error) => error,
              );
            expect(wrongScope?.code).toBe('output_target_invalid');
            const db = new Database(f.profile.databasePath, { readonly: true });
            try {
              const query = db.query(
                "SELECT * FROM command WHERE session_id=? AND kind='extension.invoke'",
              );
              query.safeIntegers(true);
              const command = query.get(sessionId) as Record<
                string,
                string | number | bigint | null
              >;
              const reader = {
                row(sql: string, ...args: (string | number | bigint | null)[]) {
                  const query = db.query(sql);
                  query.safeIntegers(true);
                  return query.get(...args);
                },
              } as SqliteOperations;
              expect(isOutputCollectionCommand(reader, command)).toBe(true);
              for (const change of [
                { id: 'forged-output-collect' },
                { subject_id: 'other-subject' },
                { session_id: 's' },
                {
                  request_json: JSON.stringify({
                    ...JSON.parse(String(command.request_json)),
                    input: { collectionId: page.collections[0]!.collectionId, attempt: 2 },
                  }),
                },
              ] as Record<string, string | number | bigint | null>[])
                expect(isOutputCollectionCommand(reader, { ...command, ...change })).toBe(false);
            } finally {
              db.close();
            }
            expect((await f.runtime.queryOutputFiles(scope)).items).toEqual(page.items);
          }
        } finally {
          await f.close();
        }
      },
      15000,
    );
  }

  nativeTest(
    'settled child output still obeys revoked workspace trust without rerunning its Shell',
    async () => {
      const f = await fixture({
        mode: 'full',
        child: true,
        hostBoundary: true,
        persistentPermissions: true,
        delayCollection: true,
        command: 'printf private > "$KITE_OUTPUT_DIR/report.txt"',
        review: 'ask_user',
      });
      try {
        await f.submit();
        await f.done();
        const sessionId = await until(async () => {
          const carrier = (await f.store.listExecutions('s')).find((row) => row.childSessionId);
          return carrier?.status === 'succeeded' ? carrier.childSessionId! : undefined;
        });
        const trust = await f.permissionManagement.readTrust({ ...f.base, workspaceId: 'w' });
        await f.permissionManagement.setTrust({
          ...f.base,
          workspaceId: 'w',
          commandId: 'revoke-output-trust',
          trusted: false,
          canonicalIdentity: trust.canonicalIdentity,
          externalReadScopeDigest: trust.externalReadScopeDigest,
          ifRevision: trust.revision,
        });
        f.releaseCollection();
        const page = await until(async () => {
          const page = await f.runtime.queryOutputFiles({ ...f.base, sessionId });
          return page.collections[0]?.state === 'failed' ? page : undefined;
        });
        expect(page.items).toEqual([]);
        expect(page.collections[0]).toMatchObject({
          state: 'failed',
          errorCode: 'output_collection_permission_denied',
          publishedCount: 0,
        });
        const executions = await f.store.listExecutions(sessionId);
        expect(executions.filter((row) => row.definitionId === 'shell.command')).toHaveLength(1);
        expect(page.collections[0]?.retryUntil).toBeUndefined();
        expect(
          executions.find((row) => row.definitionId === 'builtin.files/collect'),
        ).toBeUndefined();
        const action = executions.find(
          (row) => row.definitionId === 'builtin.files/collect-outputs',
        );
        expect(action).toMatchObject({
          status: 'failed',
          result: {
            outcome: 'failed',
            details: { adapterAttempted: false, code: 'permission_denied' },
          },
        });
        expect((action?.result as { content?: string })?.content).toContain('workspace_untrusted');
        expect(f.a.reviews).toEqual([]);
        // Recreate the historical crash window: a durable denied Action whose
        // collection had not yet been closed. Cold recovery must preserve denial.
        const original = {
          result: action!.result,
          resultRevision: action!.resultRevision,
          status: action!.status,
        };
        await f.runtime.close();
        const db = new Database(f.profile.databasePath);
        try {
          const row = db
            .query<{ json: string }, [string]>('SELECT json FROM extension_record WHERE key=?')
            .get(page.collections[0]!.collectionId)!;
          const c = JSON.parse(row.json);
          c.state = 'pending';
          c.errorCode = null;
          c.retryUntil = null;
          db.run('UPDATE extension_record SET json=? WHERE key=?', JSON.stringify(c), c.id);
        } finally {
          db.close();
        }
        const reopened = await openSqliteStore({
          dataRoot: f.profile.dataRoot,
          profile: f.profile.profile,
        });
        try {
          const owner = await reopened.acquireSessionOwner('s', 'cold-child-output');
          expect(owner).not.toBeNull();
          const after = await reopened.getExecution(action!.id);
          expect({
            result: after!.result,
            resultRevision: after!.resultRevision,
            status: after!.status,
          }).toEqual(original);
          const collection = await reopened.getOutputCollection({
            ...f.base,
            sessionId,
            collectionId: page.collections[0]!.collectionId,
          });
          expect(collection).toMatchObject({
            state: 'failed',
            errorCode: 'output_collection_permission_denied',
            retryUntil: null,
            attempt: 1,
          });
          expect(
            (await reopened.listExecutions(sessionId)).filter(
              (e) => e.definitionId === 'shell.command',
            ),
          ).toHaveLength(1);
        } finally {
          await reopened.close();
        }
      } finally {
        await f.close();
      }
    },
    15000,
  );

  for (const stopChild of [false, true])
    nativeTest(
      `${stopChild ? 'child' : 'root'} Stop includes high-sequence child output; explicit retry archives only the original staging`,
      async () => {
        const f = await fixture({
          mode: 'full',
          child: true,
          hostBoundary: true,
          persistentPermissions: true,
          delayCollection: true,
          childSequenceGap: true,
          command: 'printf stopped > "$KITE_OUTPUT_DIR/report.txt"',
        });
        try {
          await f.submit();
          await f.done();
          const sessionId = await until(async () => {
            const e = (await f.store.listExecutions('s')).find((e) => e.childSessionId);
            return e?.status === 'succeeded' ? e.childSessionId! : undefined;
          });
          const scope = { ...f.base, sessionId };
          const db = new Database(f.profile.databasePath, { readonly: true });
          try {
            const child = await until(
              async () =>
                db
                  .query<{ seq: number }, [string]>(
                    "SELECT seq FROM command WHERE session_id=? AND kind='extension.invoke'",
                  )
                  .get(sessionId) ?? undefined,
            );
            const root = db
              .query<{ next_seq: number }, []>("SELECT next_seq FROM session WHERE id='s'")
              .get()!;
            expect(child.seq).toBeGreaterThan(root.next_seq);
          } finally {
            db.close();
          }
          const requests = f.a.requests.length;
          const producer = await childProducerSnapshot(f, sessionId);
          await f.runtime.cancelSession({
            ...(stopChild ? scope : f.base),
            commandId: 'stop-child-output',
            includeBackground: true,
          });
          f.releaseCollection();
          const page = await until(async () => {
            const p = await f.runtime.queryOutputFiles(scope);
            return p.collections[0]?.state === 'failed' ? p : undefined;
          });
          expect(page.items).toEqual([]);
          expect(page.collections[0]?.errorCode).toBe('output_collection_cancelled');
          expect(
            (await f.store.listExecutions(sessionId)).some(
              (e) => e.definitionId === 'builtin.files/collect' && e.authorization?.dispatched,
            ),
          ).toBe(false);
          expect(await childProducerSnapshot(f, sessionId)).toEqual(producer);
          if (!stopChild) expect(f.a.requests).toHaveLength(requests);
          await f.runtime.retryOutputCollection({
            ...scope,
            collectionId: page.collections[0]!.collectionId,
            expectedRevision: page.collections[0]!.revision,
          });
          const ready = await until(async () => {
            const p = await f.runtime.queryOutputFiles(scope);
            return p.collections[0]?.state === 'ready' ? p : undefined;
          });
          expect(ready.items).toHaveLength(1);
          if (stopChild) await expectOriginalChildReport(f, sessionId, requests);
          else expect(f.a.requests).toHaveLength(requests);
          expect(await childProducerSnapshot(f, sessionId)).toEqual(producer);
          expect(
            (await f.store.listExecutions(sessionId)).filter(
              (e) => e.definitionId === 'shell.command',
            ),
          ).toHaveLength(1);
        } finally {
          await f.close();
        }
      },
      15000,
    );

  nativeTest(
    'two live children keep same-named Shell deliveries in distinct source sessions',
    async () => {
      const f = await fixture({
        mode: 'full',
        child: true,
        childCount: 2,
        hostBoundary: true,
        persistentPermissions: true,
        review: 'ask_user',
        command: 'sleep 0.1; printf "%s" "$$" > "$KITE_OUTPUT_DIR/report.txt"',
      });
      try {
        await f.submit();
        await f.done();
        const carriers = await until(async () => {
          const rows = (await f.store.listExecutions('s')).filter((e) => e.childSessionId);
          return rows.length === 2 && rows.every((e) => e.status === 'succeeded')
            ? rows
            : undefined;
        });
        const targets = [],
          values = [];
        for (const carrier of carriers) {
          const scope = { ...f.base, sessionId: carrier.childSessionId! };
          const page = await until(async () => {
            const page = await f.runtime.queryOutputFiles(scope);
            return page.items.length === 1 && page.collections[0]?.state === 'ready'
              ? page
              : undefined;
          });
          const target = page.items[0]!;
          targets.push(target);
          const record = await f.runtime.resolveOutputFile({ ...scope, target });
          const bytes = await f.runtime.readArtifact({
            ...scope,
            refId: record.reference.id,
            scope: record.reference.scope,
          });
          values.push(new TextDecoder().decode(bytes.content));
          expect(target.name).toBe('report.txt');
          expect(
            (await f.store.listExecutions(scope.sessionId)).filter(
              (e) => e.definitionId === 'shell.command',
            ),
          ).toHaveLength(1);
        }
        expect(targets[0]!.fileId).not.toBe(targets[1]!.fileId);
        expect(targets[0]!.sessionId).not.toBe(targets[1]!.sessionId);
        expect(values[0]).not.toBe(values[1]);
        expect((await f.runtime.queryOutputFiles(f.base)).items).toEqual([]);
        expect(f.a.reviews).toEqual([]);
      } finally {
        await f.close();
      }
    },
    15000,
  );

  nativeTest(
    'failed child collection retries its exact staging after child completion without rerunning Shell',
    async () => {
      const f = await fixture({
        mode: 'full',
        child: true,
        hostBoundary: true,
        persistentPermissions: true,
        command: 'ln -s "$PWD/source.txt" "$KITE_OUTPUT_DIR/report.txt"',
      });
      try {
        writeFileSync(join(f.workspace, 'source.txt'), 'outside-not-collected');
        await f.submit();
        await f.done();
        const sessionId = await until(async () => {
          const e = (await f.store.listExecutions('s')).find((e) => e.childSessionId);
          return e?.status === 'succeeded' ? e.childSessionId! : undefined;
        });
        const scope = { ...f.base, sessionId };
        const failed = await until(async () => {
          const p = await f.runtime.queryOutputFiles(scope);
          return p.collections[0]?.state === 'failed' ? p : undefined;
        });
        expect(failed.items).toEqual([]);
        expect(failed.collections[0]?.errorCode).toBe('output_file_unsafe');
        const c = await f.store.getOutputCollection({
          ...scope,
          collectionId: failed.collections[0]!.collectionId,
        });
        const path = join(c!.allocation.outputIdentity.canonical, 'report.txt');
        rmSync(path);
        writeFileSync(path, 'recovered-exact-staging');
        const requests = f.a.requests.length;
        const producer = await childProducerSnapshot(f, sessionId);
        await f.runtime.retryOutputCollection({
          ...scope,
          collectionId: c!.id,
          expectedRevision: failed.collections[0]!.revision,
        });
        const ready = await until(async () => {
          const p = await f.runtime.queryOutputFiles(scope);
          return p.collections[0]?.state === 'ready' ? p : undefined;
        });
        const record = await f.runtime.resolveOutputFile({ ...scope, target: ready.items[0]! });
        const bytes = await f.runtime.readArtifact({
          ...scope,
          refId: record.reference.id,
          scope: record.reference.scope,
        });
        expect(new TextDecoder().decode(bytes.content)).toBe('recovered-exact-staging');
        await expectOriginalChildReport(f, sessionId, requests);
        expect(await childProducerSnapshot(f, sessionId)).toEqual(producer);
        expect(
          (await f.store.listExecutions(sessionId)).filter(
            (e) => e.definitionId === 'shell.command',
          ),
        ).toHaveLength(1);
        expect(
          (await f.store.getOutputCollection({ ...scope, collectionId: c!.id }))?.attempt,
        ).toBe(2);
      } finally {
        await f.close();
      }
    },
    15000,
  );

  for (const cancelled of [false, true])
    nativeTest(
      `cold root owner ${cancelled ? 'preserves cancelled' : 'dispatches pending'} child collection without model or Shell replay`,
      async () => {
        const f = await fixture({
          mode: 'full',
          child: true,
          hostBoundary: true,
          persistentPermissions: true,
          command: 'ln -s "$PWD/source.txt" "$KITE_OUTPUT_DIR/report.txt"',
        });
        let reopened: ReturnType<typeof createRuntime> | undefined;
        let artifacts: ReturnType<typeof createArtifactStore> | undefined;
        try {
          writeFileSync(join(f.workspace, 'source.txt'), 'not-collected');
          await f.submit();
          await f.done();
          const sessionId = await until(async () => {
            const e = (await f.store.listExecutions('s')).find((e) => e.childSessionId);
            return e?.status === 'succeeded' ? e.childSessionId! : undefined;
          });
          const scope = { ...f.base, sessionId };
          const failed = await until(async () => {
            const p = await f.runtime.queryOutputFiles(scope);
            return p.collections[0]?.state === 'failed' ? p : undefined;
          });
          const c = await f.store.getOutputCollection({
            ...scope,
            collectionId: failed.collections[0]!.collectionId,
          });
          const path = join(c!.allocation.outputIdentity.canonical, 'report.txt');
          rmSync(path);
          writeFileSync(path, 'cold-exact-staging');
          const requests = f.a.requests.length;
          await f.runtime.close();
          const db = new Database(f.profile.databasePath);
          try {
            const pending = { ...c!, state: 'pending', errorCode: null, retryUntil: null };
            db.run('UPDATE extension_record SET json=? WHERE key=?', [
              JSON.stringify(pending),
              c!.id,
            ]);
            db.run("UPDATE execution SET state='running',cancel_requested=? WHERE id=?", [
              cancelled ? 1 : 0,
              c!.collectorExecutionId!,
            ]);
          } finally {
            db.close();
          }
          const reader = await openSqliteStore({
            dataRoot: f.profile.dataRoot,
            profile: f.profile.profile,
            mode: 'readonly',
          });
          try {
            const before = await reader.getMetadata();
            expect(
              (await reader.getOutputCollection({ ...scope, collectionId: c!.id }))?.attempt,
            ).toBe(1);
            await reader.queryOutputFiles(scope);
            expect(await reader.getMetadata()).toEqual(before);
          } finally {
            await reader.close();
          }
          const store = await openSqliteStore({
            dataRoot: f.profile.dataRoot,
            profile: f.profile.profile,
          });
          artifacts = createArtifactStore({ profile: f.profile, store });
          const host = f.createHost();
          reopened = createRuntime({
            ...host,
            store,
            artifacts,
            permissions: host.permissions!,
            extensions: [
              ...host.extensions!,
              {
                id: 'fixture.cold-trigger',
                version: '1',
                apiMajor: 1,
                actions: [
                  {
                    id: 'wake',
                    version: '1',
                    description: 'No-effect owned dispatch fixture',
                    inputSchema: { type: 'object' },
                    async prepare(input) {
                      return input;
                    },
                    async execute() {
                      return { outcome: 'succeeded' as const, content: 'no effect' };
                    },
                  },
                ],
              },
            ],
          });
          host.permissionManagement!(reopened);
          // An explicit root dispatch acquires the physical owner. This deliberately
          // unknown Action is rejected; it cannot run a model or act as a collector.
          await reopened.submitCommand({
            ...f.base,
            commandId: 'cold-root-dispatch',
            request: {
              kind: 'extension.invoke',
              extensionId: 'fixture.cold-trigger',
              actionId: 'wake',
              definitionVersion: '1',
              input: {},
            },
          });
          await reopened.waitForCommand('cold-root-dispatch', { timeoutMs: 5000 });
          const page = await until(async () => {
            const p = await reopened!.queryOutputFiles(scope);
            return p.collections[0]?.state === (cancelled ? 'failed' : 'ready') ? p : undefined;
          });
          expect(page.items).toHaveLength(cancelled ? 0 : 1);
          expect(
            (await store.getOutputCollection({ ...scope, collectionId: c!.id }))?.attempt,
          ).toBe(cancelled ? 1 : 2);
          expect(
            (await store.listExecutions(sessionId)).filter(
              (e) => e.definitionId === 'shell.command',
            ),
          ).toHaveLength(1);
          expect(f.a.requests).toHaveLength(requests);
          await until(async () => (reopened!.getLifecycleState().busy ? undefined : true));
          const owner = await store.acquireSessionOwner('s', 'post-cold-probe');
          expect(owner).not.toBeNull();
          if (owner) expect(await store.releaseSessionOwner(owner)).toBe(true);
        } finally {
          await reopened?.close();
          await artifacts?.close();
          await f.close();
        }
      },
      15000,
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
    'default delegated Shell preserves accepted parent/child policy snapshots for Full and unattended Auto',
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
        expect(readFileSync(outside, 'utf8')).toBe('full');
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
            authorization: { dispatched: true },
          }),
          expect.objectContaining({
            definitionId: 'agent/general',
            authorization: { dispatched: true },
          }),
        ]);
        expect(f.a.reviews).toHaveLength(0);
        expect(readFileSync(outside, 'utf8')).toBe('full');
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
            return intersection(intersection(leaf, leaf), leaf);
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

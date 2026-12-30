import { expect, test } from 'bun:test';
import type { StartupWorktreeAttemptView } from '@kite-ai/service/paired';
import type { StartupWorktreePort } from '../../electron/conversation-worktree';
import { ScheduledTaskRunner } from '../../electron/scheduled-task-runner';
import { fakeClient, fixture } from '../scheduled-task-runner/fixture';

for (const outcome of [
  'accepted',
  'failed',
  'missing-branch',
  'wrong-branch',
  'lost',
  'mismatch',
  'unavailable',
  'permission',
  'refused',
  'wrong-store',
] as const) {
  test(`scheduled worktree ${outcome} never posts a fallback Run or repeats a mutation after restart`, async () => {
    const f = fixture(),
      c = fakeClient(f),
      calls: string[] = [];
    const { nextRunAt: _next, updatedAt: _updated, createdAt: _created, ...input } = f.task;
    const branch =
      outcome === 'accepted' || outcome === 'missing-branch' || outcome === 'wrong-branch'
        ? 'release/next'
        : undefined;
    f.data.saveScheduledTask(
      {
        ...input,
        independentWorktree: true,
        ...(branch && { worktreeBranch: branch }),
        permissionMode: 'accept_edits',
        schedule: { ...input.schedule, fixedTimeZone: 'UTC' },
      },
      f.clock.now(),
    );
    Object.assign(c.client, {
      async getPermissionMode(sessionId: string) {
        return {
          sessionId,
          scopeSessionId: sessionId,
          storeId: 'store',
          revision: '1',
          defaultRevision: '1',
        };
      },
      async setPermissionMode(_session: string, request: { mode: string; makeDefault: boolean }) {
        calls.push('permission');
        expect(request).toMatchObject({ mode: 'accept_edits', makeDefault: false });
        return { state: outcome === 'permission' ? 'failed' : 'applied' };
      },
    });
    let row: StartupWorktreeAttemptView;
    if (outcome === 'wrong-store') {
      const get = c.client.getView.bind(c.client);
      c.client.getView = async (id) => ({ ...(await get(id)), storeId: 'different' });
    }
    const worktree: StartupWorktreePort = async (request) => {
      calls.push(request.operation);
      if (request.operation === 'reserve') {
        if (outcome === 'refused')
          throw Object.assign(Error('untrusted'), { code: 'workspace_untrusted' });
        expect(request.content).toBe(input.prompt);
        expect(request.startBranch).toBe(branch);
        expect('startBranch' in request).toBe(branch !== undefined);
        const original = f.data.scheduledTaskRuns()[0]!;
        expect(request).toMatchObject({
          workspaceId: input.workspaceId,
          sessionId: original.sessionId,
          creationCommandId: original.createCommandId,
          commandId: original.startCommandId,
        });
        row = {
          storeId: 'store',
          sessionId: original.sessionId,
          workspaceId: 'workspace',
          creationCommandId: original.createCommandId,
          commandId: original.startCommandId,
          ...(branch && { startBranch: outcome === 'wrong-branch' ? 'other' : branch }),
          phase: 'reserved',
          revision: '0',
        };
        c.commands.set(original.createCommandId, {
          sessionId: original.sessionId,
          id: original.createCommandId,
          kind: 'session.create',
          status: 'applied',
          originStoreId: 'store',
          receipt: { sessionId: original.sessionId },
          cancelRequestedAt: null,
        });
      } else if (request.operation === 'submit') {
        expect(request.request).toEqual({
          kind: 'run.start',
          content: input.prompt,
          modelId: 'fixed',
        });
        row.phase = outcome === 'failed' ? 'failed' : 'creating';
        if (outcome === 'failed') row.code = 'temporary_worktree_target';
        if (outcome === 'missing-branch') {
          row.phase = 'failed';
          row.code = 'invalid_base_ref';
        }
        if (outcome === 'accepted' || outcome === 'lost') {
          // Model the Service admitting the original request before the HTTP response is lost.
          await c.client.startRun(row.sessionId, {
            ...request.request,
            expectedStoreId: input.storeId,
            commandId: row.commandId,
          });
          if (outcome === 'lost') throw Error('receipt_lost');
        }
      } else if (request.operation === 'failPreparation') {
        row.phase = 'failed';
        row.code = request.reason;
      }
      return {
        attempts: [outcome === 'mismatch' ? { ...row, sessionId: 'different' } : { ...row }],
      };
    };
    const opts = {
      worktree: outcome === 'unavailable' ? undefined : worktree,
      clock: f.clock,
      timeZone: () => 'America/New_York',
    };
    let runner = new ScheduledTaskRunner(c.client, f.data, opts);
    try {
      runner.start();
      if (outcome === 'missing-branch') {
        await runner.tick();
        f.advance(60_000);
        await runner.tick();
      } else await runner.runNow('task');
      await runner.stop();
      expect(c.posts).toEqual(outcome === 'accepted' || outcome === 'lost' ? ['start'] : []);
      if (outcome === 'missing-branch') {
        expect(calls).toEqual(['reserve', 'permission', 'submit']);
        expect(f.data.scheduledTaskRuns()[0]).toMatchObject({
          task: { worktreeBranch: branch },
          status: 'failed',
          error: 'scheduled_worktree_branch_unavailable',
          settlementVersion: 1,
        });
        return;
      }
      if (outcome === 'wrong-branch') {
        expect(calls).toEqual(['reserve']);
        expect(f.data.scheduledTaskRuns()[0]).toMatchObject({
          status: 'unknown',
          error: 'scheduled_worktree_unconfirmed',
        });
        return;
      }
      if (outcome === 'refused' || outcome === 'wrong-store') {
        expect(calls).toEqual(['reserve']);
        expect(f.data.scheduledTaskRuns()[0]).toMatchObject(
          outcome === 'refused'
            ? { status: 'failed', error: 'workspace_untrusted', settlementVersion: 1 }
            : { status: 'unknown', error: 'scheduled_worktree_unconfirmed' },
        );
        return;
      }
      if (outcome === 'failed')
        expect(f.data.scheduledTaskRuns()[0]?.error).toBe('scheduled_worktree_directory');
      if (outcome === 'permission')
        expect(calls).toEqual(['reserve', 'permission', 'failPreparation', 'lookup']);
      if (outcome === 'mismatch') expect(calls).toEqual(['reserve']);
      if (outcome === 'unavailable') expect(calls).toEqual([]);
      if (outcome === 'failed' || outcome === 'accepted' || outcome === 'lost')
        expect(calls).toEqual(['reserve', 'permission', 'submit']);
      if (outcome === 'failed' || outcome === 'permission' || outcome === 'unavailable') {
        expect(f.data.scheduledTaskRuns()[0]).toMatchObject({
          status: 'failed',
          settlementVersion: 1,
        });
        return;
      }
      if (outcome === 'lost' || outcome === 'mismatch')
        expect(f.data.scheduledTaskRuns()[0]?.status).toBe('unknown');
      if (outcome !== 'mismatch') {
        row!.phase = 'accepted';
      }
      const previous = calls.length;
      if (outcome === 'accepted') {
        f.data.saveScheduledTask(
          { ...input, independentWorktree: true, worktreeBranch: 'release/later' },
          f.clock.now(),
        );
        expect(f.data.scheduledTaskRuns()[0]?.task.worktreeBranch).toBe(branch);
      }
      runner = new ScheduledTaskRunner(c.client, f.data, opts);
      runner.start();
      await runner.tick();
      expect(calls.slice(previous)).toEqual(['lookup']);
      expect(f.data.scheduledTaskRuns()[0]?.status).toBe(
        outcome === 'mismatch' ? 'unknown' : 'waiting',
      );
      expect(c.posts).toEqual(outcome === 'mismatch' ? [] : ['start']);
    } finally {
      await runner.stop();
      f.db.close();
    }
  });
}

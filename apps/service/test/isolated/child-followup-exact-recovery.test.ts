import { expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentError, createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { hostFor, settings } from '../fixtures/child-followup-current-binding-crash';

test(
  'cold exact preparation of an interrupted child follow-up rejects authority drift without dispatching or duplicating old work',
  async () => {
    const directory = temporaryDirectory('kite-child-exact-recovery-');
    const profile = selectProfile({ dataRoot: join(directory, 'data'), profile: 'owned' });
    const child = Bun.spawn(
      [
        process.execPath,
        '--no-install',
        join(import.meta.dir, '../fixtures/child-followup-current-binding-crash.ts'),
        directory,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    let store: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
    let runtime: ReturnType<typeof createRuntime> | undefined;
    try {
      const deadline = Date.now() + (process.platform === 'win32' ? 60000 : 15000);
      while (!existsSync(join(directory, 'ready.json'))) {
        if (Date.now() > deadline || child.exitCode !== null) {
          if (child.exitCode === null) child.kill('SIGKILL');
          await child.exited;
          throw Error(`child exact fixture failed: ${await new Response(child.stderr).text()}`);
        }
        await Bun.sleep(10);
      }
      const ready = JSON.parse(readFileSync(join(directory, 'ready.json'), 'utf8')) as {
        expectedStoreId: string;
        sessionId: string;
        subjectId: string;
        runId: string;
        expectedOwnerGeneration: string;
        parentExecutionId: string;
        childExecutionId: string;
        childRunId: string;
        childSessionId: string;
        childCarrierId: string;
      };
      child.kill('SIGKILL');
      await child.exited;
      store = await openSqliteStore(profile);
      const originalRoot = await store.getRun(ready.runId);
      const originalChild = await store.getRun(ready.childRunId);
      expect(originalRoot?.isActive).toBeTrue();
      expect(originalChild?.isActive).toBeTrue();
      expect(originalChild?.carrierExecutionId).toBe(ready.childCarrierId);
      const freshAnchor = await store.readSessionModelAnchors({
        expectedStoreId: ready.expectedStoreId,
        sessionId: ready.childSessionId,
        workspaceId: 'w',
        toolRunId: ready.childRunId,
      });
      // Previous no-search decisions are not a new Run's native search grant
      // or denial. Only the first actual dispatched input seals its decision.
      expect(freshAnchor?.firstWorkspaceModelId).toBeNull();
      expect(freshAnchor?.nativeSearch).toBeUndefined();
      expect(await store.getExecution(ready.childExecutionId)).toMatchObject({
        status: 'planned',
        modelDispatched: false,
      });
      const host = hostFor(profile);
      runtime = createRuntime({
        ...host,
        store,
        permissions: host.permissions!,
        artifacts: createArtifactStore({ profile, store }),
      });
      host.permissionManagement!(runtime);
      const carrier = (await store.getExecution(ready.childCarrierId))!;
      const parentExecution = (await store.getExecution(carrier.parentExecutionId!))!;
      const parentCommand = (await store.getCommand(parentExecution.originCommandId))!;
      const parentSession = (await store.getSession(ready.sessionId))!;
      const workspace = (await store.getWorkspace(parentSession.workspaceId))!;
      const parentRun = originalRoot!;
      expect(carrier.childSessionId).toBe(ready.childSessionId);
      expect(parentExecution.runId).toBe(ready.runId);
      expect(parentExecution.sessionId).toBe(parentSession.id);
      expect(carrier.originStoreId).toBe(ready.expectedStoreId);
      const signal = AbortSignal.timeout(process.platform === 'win32' ? 20000 : 5000);
      const parentTools = (
        parentRun.configuration as {
          tools: { id: string; version: string; extensionId: string | null }[];
        }
      ).tools;
      expect(parentTools.some(({ id }) => id === 'files.read')).toBeTrue();
      // The original interrupted Run and carrier are read directly from the
      // cold Store; revoke current authority before actual exact preparation.
      writeFileSync(
        join(profile.profilePath, 'config.jsonc'),
        JSON.stringify({
          ...settings,
          agent: { ...settings.agent, tools: { mode: 'all', exclude: ['files.read'] } },
        }),
      );
      const error = await host.resolveChildRunConfiguration!({
        configurationId: carrier.childConfiguration!.id,
        originalConfiguration: carrier.childConfiguration!,
        originalConfigurationPurpose: 'restore',
        originalRun: originalChild!,
        parentExecution,
        parentRun,
        parentTools,
        parentSession,
        command: parentCommand,
        workspace,
        signal,
        records: {
          forExtension: () => ({ get: async () => null }),
        },
      }).then(
        async (prepared) => {
          await prepared.dispose?.();
          return null;
        },
        (error: unknown) => error,
      );
      expect(error).toBeInstanceOf(AgentError);
      expect(['child_tool_unavailable', 'recovery_configuration_changed']).toContain(
        (error as AgentError).code,
      );
      // A direct same-Run root preparation also refuses the changed sealed
      // configuration. Recovery never becomes a new task to avoid this denial.
      const rootError = await host.resolveRecoveryRunConfiguration!({
        command: parentCommand,
        run: parentRun,
        session: parentSession,
        workspace,
        signal,
      }).then(
        async (prepared) => {
          await prepared.dispose?.();
          return null;
        },
        (error: unknown) => error,
      );
      expect(rootError).toMatchObject({ code: 'recovery_configuration_changed' });
      expect((await store.getView(ready.childSessionId)).runs).toHaveLength(2);
      expect((await store.getRun(ready.childRunId))?.configuration).toEqual(
        originalChild?.configuration,
      );
      expect((await store.getRun(ready.runId))?.configuration).toEqual(originalRoot?.configuration);
      expect(await store.getExecution(ready.childExecutionId)).toMatchObject({
        status: 'planned',
        modelDispatched: false,
      });
      expect(await store.getExecution(ready.parentExecutionId)).toMatchObject({
        status: 'planned',
        modelDispatched: false,
      });
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
        await child.exited;
      }
      await runtime?.close();
      await store?.close();
      removeTemporaryDirectory(directory);
    }
  },
  process.platform === 'win32' ? 120000 : 30000,
);

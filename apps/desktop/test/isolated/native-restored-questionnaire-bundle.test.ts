import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import type { ProfileBackup } from '@kite-ai/agent/maintenance';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { verifyNativeRuntimeBundle } from '@kite-ai/service/native-runtime-assets';
import { askUserReply } from '../../../../tests/fixtures/ask-user-reply';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import {
  localModelConfiguration,
  userConfigurationPath,
} from '../../../service/test/fixtures/user-configuration-fixture';
import { buildNativeCandidate } from '../../scripts/build-native';
import { buildNativeDriver } from '../native-driver-build.fixture';
import { withStoppedNativeStore } from '../native-stopped-store.fixture';

const maintenanceTimeoutMs = 15_000;

test.skipIf(process.platform !== 'darwin')(
  'installed default PC preserves the original answered questionnaire in source and sealed Fork after installed backup/restore and cold reopen',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-native-restored-questionnaire-')),
      home = join(root, 'home'),
      workspace = join(home, 'workspace'),
      prefix = join(root, 'installed'),
      content = '问答后的原任务已完成',
      awaiting = '两道题已发出，等待回答。',
      firstSaved = '已收到第一题的回答。',
      answers = { q1: '原 PC 界面', q2: '  原 PC 界面🙂é\n保留 空格  ' },
      questions = [
        {
          question: '第一题：保留哪个实现？',
          options: [
            { label: answers.q1, description: '迁入原客户端实现', recommended: true },
            { label: '其他实现', description: '另一种选择' },
            { label: '暂缓迁移', description: '保留两个实现以便核对' },
          ],
        },
        {
          question: '第二题：迁移说明？',
          options: [
            { label: '选项一', description: '第一项' },
            { label: '选项二', description: '第二项' },
            { label: '选项三', description: '第三项' },
          ],
        },
      ],
      profile = selectProfile({
        dataRoot: join(home, '.kite-code/unified-agent'),
        profile: 'default',
      });
    privateDirectory(workspace);
    let driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined,
      out: Promise<string> | undefined,
      err: Promise<string> | undefined,
      provider: ReturnType<typeof Bun.serve> | undefined,
      requests = 0,
      restores = 0,
      currentStoreId = '';
    try {
      const releaseRoot = resolve(import.meta.dir, '../../../../scripts/release'),
        installModule = join(releaseRoot, 'native-install.ts'),
        terminalModule = join(releaseRoot, 'terminal-bundle.ts'),
        { installNativeBundle, uninstallNativeBundle } = await import(installModule),
        { buildTerminalBundle, installedElectronDist } = await import(terminalModule);
      const electronDist = installedElectronDist(resolve(import.meta.dir, '../../../..')),
        terminal = await buildTerminalBundle({
          destination: join(root, 'terminal-build'),
          electronDist,
        }),
        built = await buildNativeCandidate({
          testDiagnostics: true,
          terminalRoot: terminal.root,
          electronDist,
          outdir: join(root, 'source'),
        });
      renameSync(built.root, join(root, 'relocated'));
      rmSync(terminal.root, { recursive: true, force: true });
      const installation = installNativeBundle({ bundleRoot: join(root, 'relocated'), prefix }),
        candidate = verifyNativeRuntimeBundle(installation.releaseRoot);
      expect(candidate.digest).toBe(built.digest);
      expect(existsSync(built.root)).toBe(false);
      expect(existsSync(terminal.root)).toBe(false);
      const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
      let originalStoreId: string;
      try {
        originalStoreId = (await store.getMetadata()).storeId;
        await store.createWorkspace({
          expectedStoreId: originalStoreId,
          id: 'w',
          name: 'Original questionnaire workspace',
          rootUri: pathToFileURL(workspace).href,
        });
        for (const [id, title] of [
          ['s', 'Source questions'],
          ['other', 'Other questions'],
        ])
          await store.createSession({
            expectedStoreId: originalStoreId,
            subjectId: 'local-user',
            commandId: `create-${id}`,
            sessionId: id!,
            workspaceId: 'w',
            title: title!,
          });
      } finally {
        await store.close();
      }
      const unlocked = () => {
        for (const path of [candidate.root, candidate.terminal.root]) {
          const lease = acquireArtifactAccess({ root: path, mode: 'exclusive' });
          lease.release();
        }
      };
      const maintenance = async (args: string[]) => {
        const child = Bun.spawn([join(prefix, 'bin/kite'), 'maintenance', ...args], {
            cwd: home,
            env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
          }),
          output = new Response(child.stdout).text(),
          error = new Response(child.stderr).text(),
          timer = setTimeout(() => child.kill('SIGKILL'), maintenanceTimeoutMs);
        try {
          const exit = await child.exited,
            stderr = await error,
            stdout = await output;
          expect(exit, stderr).toBe(0);
          expect(stderr).toBe('');
          const result = JSON.parse(stdout);
          expect(result.kind).toBe('offline_maintenance');
          expect(result.coverage.profileComplete).toBe(false);
          return result;
        } finally {
          clearTimeout(timer);
          if (child.exitCode === null) {
            child.kill('SIGKILL');
            await child.exited;
          }
          await Promise.all([output, error]);
        }
      };
      // A sealed card may reuse its saved receipt. Verify the exact execution at rest without
      // depending on whether Main needs another HTTP read to render it.
      const readQuestion = (storeId: string, executionId: string) =>
        withStoppedNativeStore(profile, async (coldProfile) => {
          const cold = await openSqliteStore({
            dataRoot: coldProfile.dataRoot,
            profile: coldProfile.profile,
            mode: 'readonly',
          });
          try {
            expect((await cold.getMetadata()).storeId).toBe(storeId);
            expect((await cold.getSession('s'))!.title).toBe('Source questions');
            const execution = await cold.getExecution(executionId);
            expect(execution).toMatchObject({
              id: executionId,
              originStoreId: originalStoreId,
              sessionId: 's',
              definitionId: 'ask_user',
              status: 'succeeded',
            });
            return execution!;
          } finally {
            await cold.close();
          }
        });
      let originalQuestion: Awaited<ReturnType<typeof readQuestion>> | undefined;
      let published: { questionId: string; interactionId: string }[] = [];
      const providerReplies: string[] = [];
      provider = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request, server) {
          const path = new URL(request.url).pathname;
          if (path === '/count') return new Response(String(requests));
          if (path === '/facts')
            return Response.json({ content, awaiting, firstSaved, questions, answers });
          if (path === '/unlocked') {
            unlocked();
            return Response.json({ unlocked: true });
          }
          if (path === '/restore' && request.method === 'POST') {
            expect(restores++).toBe(0);
            // This control request remains open across both sequential installed CLI commands.
            server.timeout(request, (2 * maintenanceTimeoutMs) / 1000 + 5);
            unlocked();
            originalQuestion = await readQuestion(originalStoreId, await request.text());
            const common = ['--data-root', profile.dataRoot, '--profile', profile.profile],
              backup: ProfileBackup = (
                await maintenance(['backup', ...common, '--destination', join(root, 'backups')])
              ).backup,
              restored = await maintenance([
                'restore',
                backup.directory,
                ...common,
                '--expected-store',
                originalStoreId,
                '--confirm-data-loss',
              ]);
            expect(restored.status).toBe('restored');
            expect(restored.storeId).not.toBe(originalStoreId);
            currentStoreId = restored.storeId;
            console.log(
              JSON.stringify({
                stage: 'native_restored_questionnaire_maintenance',
                manifestVersion: backup.manifest.version,
                desktopUserVersion: backup.manifest.assets.desktopUi.format?.userVersion,
              }),
            );
            return Response.json({ storeId: currentStoreId, originalStoreId });
          }
          expect(path).toBe('/v1/chat/completions');
          const body = (await request.json()) as {
            tools?: { function: { name: string } }[];
            messages: { role: string; content?: string }[];
          };
          requests++;
          expect(requests).toBeLessThanOrEqual(4);
          const replies = body.messages.filter(
            (message) => message.role === 'user' && askUserReply(message.content),
          );
          if (requests === 1) {
            expect(body.tools?.some((tool) => tool.function.name === 'ask_user')).toBe(true);
            expect(replies).toEqual([]);
          } else if (requests === 2) {
            expect(replies).toEqual([]);
            const receipt = JSON.parse(
              body.messages.find((message) => message.role === 'tool')!.content!,
            );
            published = receipt.questions;
            expect(receipt).toEqual({
              status: 'pending',
              questions: [
                { questionId: 'q1', interactionId: expect.any(String) },
                { questionId: 'q2', interactionId: expect.any(String) },
              ],
            });
            expect(new Set(published.map((entry) => entry.interactionId)).size).toBe(2);
          } else {
            const index = requests - 3;
            expect(replies).toHaveLength(index + 1);
            const raw = replies[index]!.content!;
            expect(askUserReply(raw)).toEqual({
              kind: 'ask_user.reply',
              originRunId: expect.any(String),
              status: 'answered',
              interactionId: published[index]!.interactionId,
              questions: [
                {
                  questionId: published[index]!.questionId,
                  question: questions[index]!.question,
                  answer: index === 0 ? answers.q1 : { text: answers.q2 },
                },
              ],
            });
            providerReplies.push(raw);
            expect(replies.map((message) => message.content)).toEqual(providerReplies);
          }
          const call = requests === 1;
          const reply = requests === 2 ? awaiting : requests === 3 ? firstSaved : content;
          const frame = (delta: unknown, finishReason: string | null) =>
            `data: ${JSON.stringify({ id: 'original-model', object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
          return new Response(
            `${frame(call ? { tool_calls: [{ index: 0, id: 'original-ask-call', type: 'function', function: { name: 'ask_user', arguments: JSON.stringify({ questions }) } }] } : { content: reply }, null)}${frame({}, call ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
            {
              headers: { 'content-type': 'text/event-stream' },
            },
          );
        },
      });
      writeFileSync(
        userConfigurationPath(home),
        JSON.stringify(
          localModelConfiguration(`${provider.url.href}v1`, {
            id: 'fixed',
            tools: ['ask_user'],
          }),
        ),
        { mode: 0o600 },
      );
      await buildNativeDriver(root, 'native-restored-questionnaire-electron.fixture.ts');
      driver = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          join(root, 'driver.js'),
          join(prefix, 'bin/kite-desktop'),
          home,
          provider.url.href.replace(/\/$/, ''),
          originalStoreId,
          join(candidate.root, candidate.manifest.entries.electron),
          join(candidate.terminal.root, candidate.terminal.manifest.entries.service),
        ],
        {
          cwd: home,
          env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      out = new Response(driver.stdout).text();
      err = new Response(driver.stderr).text();
      const timer = setTimeout(() => driver!.kill('SIGTERM'), 45000),
        force = setTimeout(() => driver!.kill('SIGKILL'), 50000);
      try {
        const code = await driver.exited,
          stdout = await out,
          stderr = await err;
        console.log(stdout);
        if (code || stderr) console.error(stderr);
        expect(code).toBe(0);
      } finally {
        clearTimeout(timer);
        clearTimeout(force);
      }
      expect(requests).toBe(4);
      expect(providerReplies).toHaveLength(2);
      expect(restores).toBe(1);
      expect(originalQuestion).toBeDefined();
      expect(await readQuestion(currentStoreId, originalQuestion!.id)).toEqual(originalQuestion!);
      unlocked();
      uninstallNativeBundle(prefix);
    } finally {
      if (driver?.exitCode === null) {
        driver.kill('SIGTERM');
        await driver.exited;
      }
      await Promise.all([out, err]);
      await provider?.stop(true);
      // Only descendants whose executable belongs to this unique test installation.
      for (const line of String(execFileSync('/bin/ps', ['-axo', 'pid=,command=']))
        .trim()
        .split('\n')) {
        const row = line.trim().match(/^(\d+)\s+(.+)$/);
        if (row?.[2]?.includes(`${root}/installed/`)) {
          try {
            process.kill(Number(row[1]), 'SIGKILL');
          } catch {}
        }
      }
      rmSync(root, { recursive: true, force: true });
    }
  },
  120000,
);

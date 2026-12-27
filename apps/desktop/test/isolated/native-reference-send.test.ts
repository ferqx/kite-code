import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { directoryLink, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import {
  localModelConfiguration,
  ownedUserConfiguration,
} from '../../../service/test/fixtures/user-configuration-fixture';
import { buildNativeDesktop } from '../../scripts/build-native';
import { buildNativeDriver } from '../native-driver-build.fixture';

const require = createRequire(import.meta.url);
async function bounded<T>(promise: Promise<T>, milliseconds = 15000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('native_fixture_timeout')), milliseconds);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
test.skipIf(process.platform !== 'darwin')(
  'Electron sends a bare quote, restores a draft after restart and hands off mixed inputs in one frame',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-quote-electron-'));
    const userConfiguration = ownedUserConfiguration(root);
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'desktop' }),
      workspace = join(root, 'workspace');
    mkdirSync(workspace);
    const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
    const storeId = (await store.getMetadata()).storeId;
    await store.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'Native fixture',
      rootUri: pathToFileURL(workspace).href,
    });
    for (const id of ['s', 'other'])
      await store.createSession({
        expectedStoreId: storeId,
        subjectId: 'local-user',
        commandId: `create-${id}`,
        sessionId: id,
        workspaceId: 'w',
        title: id === 's' ? 'Native A' : 'Native B',
      });
    await store.close();
    const excerpt =
      '我按“正式汇报、可直接替换内容”的方向做成 10 页宽屏模板：季度回顾、核心指标、目标复盘、项目、市场、团队、风险和 2027 计划。个人业务数据留空并用清晰字段提示，避免把虚构数字误当成真实业绩。';
    const inputs: string[][] = [];
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        if (new URL(request.url).pathname === '/count') return new Response(String(inputs.length));
        const body = (await request.json()) as { messages: { role: string; content: string }[] };
        inputs.push(
          body.messages
            .filter(
              (m) =>
                m.role === 'user' &&
                typeof m.content === 'string' &&
                m.content.includes('<reference source="message">'),
            )
            .map((m) => m.content),
        );
        const chunk = {
          id: 'native',
          object: 'chat.completion.chunk',
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                content:
                  excerpt +
                  '\n\n文件 [报告.docx](report.docx) 的说明\n\n你好！有什么需要我帮忙的？',
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        };
        return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });
    writeFileSync(
      userConfiguration.path,
      JSON.stringify(localModelConfiguration(`http://127.0.0.1:${provider.port}/v1`)),
    );
    const serviceEntrypoint = join(root, 'apps/service/dist/service.js'),
      bunExecutable = realpathSync(process.execPath),
      outdir = join(root, 'app');
    const serviceOutdir = join(root, 'apps/service/dist');
    mkdirSync(serviceOutdir, { recursive: true });
    directoryLink(
      resolve(import.meta.dir, '../../../service/node_modules'),
      join(root, 'apps/service/node_modules'),
    );
    const serviceBuild = await Bun.build({
      entrypoints: [resolve(import.meta.dir, '../../../service/src/main.ts')],
      target: 'bun',
      format: 'esm',
      packages: 'external',
      outdir: serviceOutdir,
      naming: 'service.js',
    });
    if (!serviceBuild.success)
      throw new AggregateError(serviceBuild.logs, 'private_service_build_failed');
    await buildNativeDesktop(
      {
        serviceEntrypoint,
        bunExecutable,
        serviceSha256: createHash('sha256').update(readFileSync(serviceEntrypoint)).digest('hex'),
        bunSha256: createHash('sha256').update(readFileSync(bunExecutable)).digest('hex'),
        buildId: 'native-electron-fixture',
        apiMajor: 1,
        requiredCapabilities: ['sessions', 'history', 'commands', 'permission_controls'],
        profile: { dataRoot: profile.dataRoot, profile: profile.profile },
      },
      outdir,
      // Extra diagnostic rows between the transcript and the composer change
      // Chromium's native endpoint when triple-clicking the last paragraph.
      { testDiagnostics: false },
    );
    const driverPath = await buildNativeDriver(root, 'native-reference-send.fixture.ts');
    directoryLink(resolve(import.meta.dir, '../../../../node_modules'), join(root, 'node_modules'));
    const driver = Bun.spawn(
      [
        realpathSync(Bun.which('node')!),
        driverPath,
        outdir,
        root,
        require('electron') as string,
        `http://127.0.0.1:${provider.port}`,
        bunExecutable,
      ],
      {
        stdout: 'pipe',
        stderr: 'pipe',
        env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      },
    );
    const stderrPromise = new Response(driver.stderr).text();
    try {
      const exit = await bounded(driver.exited, 45000);
      const stderr = await stderrPromise;
      if (exit !== 0) console.error(stderr.slice(0, 5000));
      expect(exit).toBe(0);
      const quote = `<reference source="message">\n  <quote>${excerpt}</quote>\n</reference>`;
      const commented = quote.replace(
        '</reference>',
        `  <comment>${'长评论'.repeat(6000)}</comment>\n</reference>`,
      );
      expect(inputs).toHaveLength(4);
      expect(inputs.slice(0, 3)).toEqual([[], [quote], [quote, `这个是什么意思\n\n${commented}`]]);
    } finally {
      driver.kill('SIGKILL');
      await driver.exited;
      provider.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  },
  60000,
);

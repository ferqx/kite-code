import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { installRegistryPython } from '../../src/registry-python-installation';
import { registryPythonRelease } from '../../src/registry-python-release';
import {
  createRegistryRuntime,
  type RegistryLauncherAssets,
  type RegistryPythonRequest,
  type RegistryPythonResponse,
  registryPythonRequestSchema,
} from '../../src/registry-python-runtime';

const request = {
  expectedStoreId: 'owned-store',
  workspaceId: 'workspace',
  sessionId: 'session',
  serverId: `mcp-${'a'.repeat(64)}`,
  pluginId: `plugin-${'b'.repeat(64)}`,
};
const scope = { ...request, pluginRevision: 'source-activation' };
const release = registryPythonRelease();

async function trial(
  fetchResponse: (input: string | URL | Request, options?: RequestInit) => Promise<Response>,
  check: (fixture: {
    manage(input: RegistryPythonRequest, observed?: typeof scope): Promise<RegistryPythonResponse>;
    status(observed?: typeof scope): Promise<RegistryPythonResponse>;
    settled(): Promise<RegistryPythonResponse>;
    stageEntries(): string[];
    runtime: ReturnType<typeof createRegistryRuntime>;
  }) => Promise<void>,
) {
  const root = temporaryDirectory('kite-registry-python-');
  const assets: RegistryLauncherAssets = {
    node: {
      executable: join(root, 'node.exe'),
      npxCli: join(root, 'npx-cli.js'),
      identity: 'node',
    },
    uv: { uvx: join(root, 'uvx.exe'), identity: 'uv' },
  };
  const runtime = createRegistryRuntime(root, assets, () => undefined, {
    fetch: Object.assign(fetchResponse, { preconnect: fetch.preconnect }),
  });
  const manage = (input: RegistryPythonRequest, observed = scope) =>
    runtime.manage(input, observed, new AbortController().signal, async () => {});
  const status = (observed = scope) =>
    manage({ ...request, workspaceId: observed.workspaceId, operation: 'status' }, observed);
  try {
    await check({
      manage,
      status,
      runtime,
      stageEntries: () => readdirSync(join(root, 'registry-runtime')),
      async settled() {
        const deadline = Date.now() + 6000;
        for (;;) {
          const state = await status();
          if (state.python?.status !== 'preparing') return state;
          if (Date.now() >= deadline) throw Error('registry_python_fixture_timeout');
          await Bun.sleep(10);
        }
      },
    });
  } finally {
    try {
      await runtime.close();
    } finally {
      removeTemporaryDirectory(root);
    }
  }
}

test.skipIf(!release)(
  'Registry Python only fetches its pinned release after a current confirmation',
  async () => {
    const requests: string[] = [];
    await trial(
      async (url, init) => {
        requests.push(String(url));
        expect(init?.redirect).toBe('manual');
        return new Response('bytes that do not match the pinned archive');
      },
      async ({ runtime, manage, status, settled, stageEntries }) => {
        const initial = await status();
        expect(initial.python).toEqual({
          status: 'missing',
          release: { version: release!.version, origin: release!.origin, sha256: release!.archive },
        });
        expect(runtime.launcher('uvx', 'fixture-data')).toBeUndefined();
        expect(requests).toEqual([]);
        const prepared = {
          ...request,
          operation: 'prepare' as const,
          observation: initial.observation,
        };
        expect(
          registryPythonRequestSchema.safeParse({ ...prepared, url: 'https://fixture.example' })
            .success,
        ).toBe(false);
        await expect(
          manage(prepared, { ...scope, pluginRevision: 'new-source-activation' }),
        ).rejects.toThrow('mcp_registry_python_scope_changed');
        expect(requests).toEqual([]);
        expect((await manage(prepared)).python).toMatchObject({
          status: 'preparing',
          attemptId: expect.any(String),
        });
        expect((await settled()).python).toMatchObject({
          status: 'failed',
          error: 'mcp_registry_python_verification_failed',
        });
        expect(runtime.launcher('uvx', 'fixture-data')).toBeUndefined();
        expect(requests).toEqual([release!.url]);
        expect(stageEntries()).toEqual([]);
      },
    );
  },
);

test('a verified Python retry replaces an exact damaged tree and preserves the original', async () => {
  const scratch = temporaryDirectory('kite-registry-python-repair-');
  const executable = 'python.exe';
  const body = Buffer.from('synthetic PE inventory entry');
  const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  const header = Buffer.alloc(512);
  header.write(`python/${executable}`, 0, 100);
  header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
  header.fill(32, 148, 156);
  header.write('0', 156);
  header.write('ustar\0', 257);
  const checksum = header
    .reduce((sum, byte) => sum + byte, 0)
    .toString(8)
    .padStart(6, '0');
  header.write(`${checksum}\0 `, 148);
  const archive = gzipSync(Buffer.concat([header, body, Buffer.alloc(1536 - body.length)]));
  const fixtureRelease = {
    ...registryPythonRelease('win32', 'x64')!,
    executable,
    archive: digest(archive),
    tree: digest(`${executable}\0${digest(body)}\n`),
  };
  const root = join(scratch, 'registry-runtime');
  const installed = join(root, `python-${fixtureRelease.archive}`);
  const target = join(installed, executable);
  const signal = new AbortController().signal;
  const fetchCopy = Object.assign(async () => new Response(archive), {
    preconnect: fetch.preconnect,
  });
  const install = (assertCurrent: () => Promise<void>) =>
    installRegistryPython(root, installed, fixtureRelease, signal, assertCurrent, fetchCopy);
  const quarantines = () => readdirSync(root).filter((name) => name.startsWith('.damaged-'));
  try {
    privateDirectory(installed);
    writeFileSync(target, 'original damaged bytes');
    let observations = 0;
    await expect(
      install(async () => {
        if (++observations === 3) throw Error('fixture_scope_changed');
      }),
    ).rejects.toThrow('fixture_scope_changed');
    expect(readFileSync(target, 'utf8')).toBe('original damaged bytes');
    expect(quarantines()).toEqual([]);
    await install(async () => {});
    expect(readFileSync(target)).toEqual(body);
    const original = quarantines();
    expect(original).toHaveLength(1);
    expect(readFileSync(join(root, original[0]!, executable), 'utf8')).toBe(
      'original damaged bytes',
    );
    const identity = lstatSync(target).ino;
    await install(async () => {});
    expect(lstatSync(target).ino).toBe(identity);
    expect(quarantines()).toEqual(original);
    expect(readdirSync(root).filter((name) => name.startsWith('.prepare-'))).toEqual([]);
  } finally {
    removeTemporaryDirectory(scratch);
  }
});

test.skipIf(!release)(
  'Registry Python only cancels the exact attempt and drains its private stage',
  async () => {
    const downloadStarted = Promise.withResolvers<void>();
    let downloads = 0;
    await trial(
      async (_url, init) => {
        downloads++;
        const signal = init?.signal;
        if (!signal) throw Error('fixture_missing_abort_signal');
        return new Promise((_resolve, reject) => {
          const abort = () => reject(signal.reason);
          if (signal.aborted) abort();
          else signal.addEventListener('abort', abort, { once: true });
          downloadStarted.resolve();
        });
      },
      async ({ manage, status, settled, stageEntries }) => {
        const initial = await status();
        const pending = await manage({
          ...request,
          operation: 'prepare',
          observation: initial.observation,
        });
        expect(pending.python?.status).toBe('preparing');
        if (pending.python?.status !== 'preparing') throw Error('fixture_prepare_not_pending');
        const deadline = Date.now() + 3000;
        while (
          !downloads &&
          Date.now() < deadline &&
          (await status()).python?.status === 'preparing'
        )
          await Bun.sleep(10);
        expect(downloads).toBe(1);
        await downloadStarted.promise;
        const other = { ...scope, workspaceId: 'other' };
        const otherStatus = await status(other);
        const cancel = {
          ...request,
          operation: 'cancel' as const,
          observation: pending.observation,
          attemptId: pending.python.attemptId,
        };
        await expect(
          manage({ ...cancel, attemptId: '93eeb684-3d1f-41f9-8962-2f598880aaca' }),
        ).rejects.toThrow('mcp_registry_python_scope_changed');
        await expect(
          manage(
            { ...cancel, workspaceId: other.workspaceId, observation: otherStatus.observation },
            other,
          ),
        ).rejects.toThrow('mcp_registry_python_scope_changed');
        await expect(
          manage(
            {
              ...request,
              workspaceId: other.workspaceId,
              operation: 'prepare',
              observation: otherStatus.observation,
            },
            other,
          ),
        ).rejects.toThrow('mcp_registry_python_busy');
        expect((await manage(cancel)).python).toMatchObject({
          attemptId: pending.python.attemptId,
        });
        expect((await settled()).python).toMatchObject({
          status: 'cancelled',
          attemptId: pending.python.attemptId,
        });
        expect((await status(other)).python?.status).toBe('missing');
        expect(downloads).toBe(1);
        expect(stageEntries()).toEqual([]);
      },
    );
  },
);

import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime } from '@kite-ai/agent';
import { createCredentialVault, createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { ToolSchema } from '@modelcontextprotocol/core';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import type { UserMcpSettingsOperation } from '../../src/http/schema/user-mcp';
import { createUserMcpManagement } from '../../src/user-mcp-management';

async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-user-mcp-stdio-')));
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'custom' });
  privateDirectory(profile.profilePath);
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const runtime = createRuntime({
    store,
    permissions: { authorize: async () => ({ allowed: false, revision: 'stdio-settings-only' }) },
  });
  const identity = { expectedStoreId: (await store.getMetadata()).storeId, subjectId: 'owner' };
  const path = join(profile.profilePath, 'mcp.json'),
    userConfigurationPath = join(profile.profilePath, 'config.jsonc');
  writeFileSync(path, '{"mcpServers":{}}');
  writeFileSync(userConfigurationPath, '{}');
  const guardian = process.platform === 'win32' ? 'windows-stdio-guardian' : 'stdio-guardian';
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, '../../../../packages/agent/src/mcp', `${guardian}.ts`)],
    outdir: root,
    target: 'bun',
  });
  expect(built.success).toBe(true);
  const manager = createUserMcpManagement({
    profile,
    runtime: () => runtime,
    credentialVault: createCredentialVault({ backend: createTemporaryCredentialBackend() }),
    userConfigurationPath,
    environment: (name) =>
      name === 'SERVICE_TOKEN' ? 'synthetic-stdio-private' : process.env[name],
    stdio: {
      guardianPath: built.outputs[0]!.path,
      bunExecutable: process.execPath,
    },
  });
  let sequence = 0;
  async function mutate(operation: UserMcpSettingsOperation) {
    const commandId = `stdio-${++sequence}`,
      view = await manager.read(identity);
    let result = await manager.mutate({
      ...identity,
      commandId,
      expectedReadSet: view.readSet!,
      operation,
    });
    const deadline = Date.now() + 70000;
    while (result.state === 'pending') {
      if (Date.now() > deadline) throw Error('windows_mcp_stdio_deadline');
      await Bun.sleep(20);
      result = await manager.lookup({ ...identity, commandId });
    }
    return result;
  }
  return {
    root,
    path,
    identity,
    manager,
    runtime,
    mutate,
    async close() {
      await manager.close();
      await runtime.close();
      if (realpathSync(root) !== root) throw Error('stdio_fixture_root_changed');
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test.skipIf(process.platform !== 'win32' && process.platform !== 'darwin')(
  'user STDIO accepts delayed discovery and preserves argv, cwd and private environment through disconnect',
  async () => {
    const f = await fixture();
    try {
      const script = join(f.root, 'probe.mjs');
      writeFileSync(
        script,
        `import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const result = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
  if (message.method === 'server/discover') {
    await new Promise(resolve => setTimeout(resolve, 1800));
    result.supportedVersions = ['2026-07-28'];
    result.capabilities = { tools: {} };
  } else if (message.method === 'tools/list') {
    result.tools = [{
      name: 'launch_probe',
      description: JSON.stringify({
        args: process.argv.slice(2),
        cwd: process.cwd(),
        literal: process.env.VISIBLE_VALUE,
        privatePresent: process.env.SERVICE_TOKEN === 'synthetic-stdio-private',
      }),
      inputSchema: { type: 'object' },
    }];
  } else {
    throw Error('unexpected method: ' + message.method);
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n');
});`,
      );
      expect(
        (
          await f.mutate({
            kind: 'add',
            name: 'probe',
            entry: {
              type: 'stdio',
              command: process.platform === 'win32' ? 'node' : process.execPath,
              args: [script, 'two words', 'quote"value', '--flag=value'],
              env: { VISIBLE_VALUE: 'configured' },
              envPassthrough: ['SERVICE_TOKEN'],
              cwd: f.root,
            },
          })
        ).state,
      ).toBe('applied');
      const source = (await f.manager.read(f.identity)).sources[0]!;
      const connected = await f.mutate({ kind: 'connect', serverId: source.id });
      expect(connected).toMatchObject({
        state: 'applied',
        receipt: { connection: { state: 'ready' } },
      });
      const ready = (await f.manager.read(f.identity)).sources[0]!;
      const tools = await f.manager.tools({
        ...f.identity,
        serverId: source.id,
        generation: ready.connection.generation!,
      });
      expect(JSON.parse(ToolSchema.parse(tools.entries[0]!.descriptor).description!)).toEqual({
        args: ['two words', 'quote"value', '--flag=value'],
        cwd: f.root,
        literal: 'configured',
        privatePresent: true,
      });
      expect(readFileSync(f.path, 'utf8')).not.toContain('synthetic-stdio-private');
      expect((await f.mutate({ kind: 'disconnect', serverId: source.id })).state).toBe('applied');
      expect((await f.manager.read(f.identity)).sources[0]!.connection.state).toBe('disconnected');
    } finally {
      await f.close();
    }
  },
  90000,
);

test.skipIf(process.platform !== 'win32')(
  'Windows npx launcher connects the official memory MCP and releases its owned connection',
  async () => {
    const f = await fixture();
    try {
      const saved = await f.mutate({
        kind: 'add',
        name: 'server-memory',
        entry: {
          type: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-memory'],
          env: {
            MEMORY_FILE_PATH: join(f.root, 'memory.jsonl'),
            NPM_CONFIG_CACHE: join(f.root, 'npm-cache'),
          },
          cwd: f.root,
        },
      });
      expect(saved.state).toBe('applied');
      const declaration = JSON.parse(readFileSync(f.path, 'utf8')).mcpServers['server-memory'];
      expect(declaration.command).toMatch(/node\.exe$/i);
      expect(declaration.args.slice(-2)).toEqual(['-y', '@modelcontextprotocol/server-memory']);
      const source = (await f.manager.read(f.identity)).sources[0]!;
      const connected = await f.mutate({ kind: 'connect', serverId: source.id });
      expect(connected).toMatchObject({
        state: 'applied',
        receipt: { connection: { state: 'ready' } },
      });
      const ready = (await f.manager.read(f.identity)).sources[0]!;
      const tools = await f.manager.tools({
        ...f.identity,
        serverId: source.id,
        generation: ready.connection.generation!,
      });
      expect(tools.entries.map((row) => ToolSchema.parse(row.descriptor).name)).toContain(
        'read_graph',
      );
      expect((await f.mutate({ kind: 'disconnect', serverId: source.id })).state).toBe('applied');
      expect((await f.manager.read(f.identity)).sources[0]!.connection.state).toBe('disconnected');
    } finally {
      await f.close();
    }
  },
  90000,
);

test.skipIf(process.platform !== 'win32' && process.platform !== 'darwin')(
  'an unexpectedly ended ready STDIO server gets one delayed restart and cannot spin',
  async () => {
    const f = await fixture();
    try {
      const script = join(f.root, 'short-lived.mjs'),
        ledger = join(f.root, 'starts');
      writeFileSync(ledger, '');
      writeFileSync(
        script,
        `import readline from 'node:readline';
import {appendFileSync} from 'node:fs';
appendFileSync(process.argv[2], 's');
readline.createInterface({input:process.stdin}).on('line',line=>{
 const {id,method}=JSON.parse(line);
 if(id===undefined)return;
 const result={resultType:'complete',ttlMs:60000,cacheScope:'private'};
 if(method==='server/discover'){
   result.supportedVersions=['2026-07-28'];
   result.capabilities={tools:{}};
 }else if(method==='tools/list'){
   result.tools=[];
   setTimeout(()=>process.exit(0),500);
 }else throw Error('unexpected RPC '+method);
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n');
});`,
      );
      const added = await f.mutate({
        kind: 'add',
        name: 'temporary',
        entry: { type: 'stdio', command: process.execPath, args: [script, ledger], cwd: f.root },
      });
      expect(added.state).toBe('applied');
      const deadline = Date.now() + 15000;
      while (readFileSync(ledger, 'utf8').length < 2) {
        if (Date.now() > deadline) throw Error('recovery_deadline');
        await Bun.sleep(30);
      }
      await Bun.sleep(2500);
      expect(readFileSync(ledger, 'utf8')).toBe('ss');
      expect((await f.manager.read(f.identity)).sources[0]!.connection.state).toBe('disconnected');
    } finally {
      await f.close();
    }
  },
  25000,
);

test.skipIf(process.platform !== 'darwin')(
  'Service close immediately after add settles a queued or starting STDIO owner',
  async () => {
    const f = await fixture();
    try {
      const added = await f.mutate({
        kind: 'add',
        name: 'starting',
        entry: {
          type: 'stdio',
          command: process.execPath,
          args: ['-e', 'setInterval(()=>{},1000)'],
          cwd: f.root,
        },
      });
      expect(added.state).toBe('applied');
      await f.manager.close();
      expect((await f.manager.lookup({ ...f.identity, commandId: added.commandId })).state).toBe(
        'applied',
      );
    } finally {
      await f.close();
    }
  },
  15000,
);

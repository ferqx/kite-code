import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { buildNativeBundle } from '../../scripts/build-native-bundle';

test('bundled Native MCP validation, plugin catalogue and paired client load in Node without loose UMD requires', async () => {
  const root = temporaryDirectory('kite-native-mcp-input-node-');
  try {
    const entry = join(root, 'entry.ts');
    const parser = resolve(import.meta.dir, '../../electron/mcp-input.ts');
    const plugins = resolve(import.meta.dir, '../../../service/src/agent-plugins.ts');
    const paired = resolve(import.meta.dir, '../../../service/src/paired.ts');
    writeFileSync(
      entry,
      `
      import assert from 'node:assert/strict';
      import {parseNativeUserMcpOperation} from ${JSON.stringify(parser)};
      import {createAgentPluginStore} from ${JSON.stringify(plugins)};
      import {launchPairedService,skipMcpCertificateVerification} from ${JSON.stringify(paired)};
      assert.equal(typeof launchPairedService,'function');
      assert.equal(typeof skipMcpCertificateVerification,'function');
      const operation = {kind:'add',name:'memory',entry:{type:'stdio',command:'npx',args:['-y','@modelcontextprotocol/server-memory']}};
      assert.deepEqual(parseNativeUserMcpOperation(operation), operation);
      assert.throws(()=>parseNativeUserMcpOperation({...operation,entry:{type:'http',url:'invalid'}}));
      assert.deepEqual(createAgentPluginStore(process.cwd()).list(), []);
      assert.equal(typeof Bun,'undefined');
      console.log('native_mcp_node_validated');
    `,
    );
    const built = await Bun.build({
      entrypoints: [entry],
      target: 'node',
      format: 'cjs',
      outdir: root,
      naming: 'parser.cjs',
    });
    expect(built.success).toBe(true);
    const isolated = join(root, 'empty');
    mkdirSync(isolated);
    const node = Bun.which('node');
    expect(node).not.toBeNull();
    const child = Bun.spawn([node!, join(root, 'parser.cjs')], {
      cwd: isolated,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, NODE_PATH: '' },
    });
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(stdout.trim()).toBe('native_mcp_node_validated');
    expect(readFileSync(join(root, 'parser.cjs'), 'utf8')).not.toContain('jsonc-parser/lib/umd');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('desktop bundles can load a transitive JSONC parser with no loose dependencies in Node', async () => {
  const root = temporaryDirectory('kite-desktop-jsonc-');
  try {
    const entry = join(root, 'entry.ts');
    const files = resolve(import.meta.dir, '../../../../packages/agent/src/config/files.ts');
    writeFileSync(
      entry,
      `
      import assert from 'node:assert/strict';
      import {readConfigurationFile} from ${JSON.stringify(files)};
      const config = readConfigurationFile({path: process.argv[2]});
      assert.equal(config.value.network.proxy, 'direct');
      console.log('jsonc-ok');
    `,
    );
    const config = join(root, 'settings.jsonc');
    writeFileSync(config, '// desktop fixture\n{"network":{"proxy":"direct"}}');
    const built = await buildNativeBundle({
      entrypoints: [entry],
      target: 'node',
      format: 'cjs',
      outdir: root,
      naming: 'app.cjs',
    });
    expect(built.success).toBe(true);
    const output = join(root, 'app.cjs');
    const run = Bun.spawn([Bun.which('node')!, output, config], {
      cwd: root,
      env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [code, stdout, stderr] = await Promise.all([
      run.exited,
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(stdout.trim()).toBe('jsonc-ok');
    expect(readFileSync(output, 'utf8')).not.toContain('jsonc-parser/lib/umd');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

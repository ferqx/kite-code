import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { directoryLink, temporaryDirectory } from '../../../tests/fixtures/test-filesystem';
import { createUserConfiguration } from '../../service/src/user-configuration';
import { initializeLivePermissionFixture } from '../../service/test/fixtures/live-permission-fixture';
import { ownedUserConfiguration } from '../../service/test/fixtures/user-configuration-fixture';
import { verifyComputerFrames, verifyComputerRun } from './native-computer-evidence.fixture';
import { specialText } from './native-computer-text.fixture';
import { buildNativePermissionFixture } from './native-permission-build.fixture';

// Explicit opt-in only. Uses the real macOS apps with a disposable profile. Only live-openai and live-vision use a paid connection.
assert(process.platform === 'darwin');
const mode = process.argv[2];
const vision = mode === 'live-vision';
const live = vision || mode === 'live-openai';
const inspect = process.argv.includes('--inspect-results');
const liveModel = 'gpt-6.1-terra';
function openaiConfiguration() {
  const models = createUserConfiguration().read().value.models as Record<string, unknown>[];
  const matching = models.filter(
    (m) =>
      m.enabled &&
      m.provider === 'openai' &&
      m.protocol === 'responses' &&
      m.baseURL === 'https://api.openai.com/v1' &&
      m.model === liveModel,
  );
  assert.equal(matching.length, 1, 'expected one enabled OpenAI Responses route');
  const id = matching[0]?.id;
  assert(typeof id === 'string');
  return id;
}
const remote = live ? openaiConfiguration() : undefined;
assert(
  live || mode === 'click' || mode === 'document' || mode === 'save' || mode === 'foreground',
  'select click, document, save, foreground, live-vision or live-openai',
);
const root = realpathSync(temporaryDirectory('kite-native-computer-'));
console.log(root);
const workspace = join(root, 'workspace');
mkdirSync(workspace);
const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'desktop' });
const store = await openSqliteStore(profile);
const { storeId: expectedStoreId } = await store.getMetadata();
const ids = { expectedStoreId, subjectId: 'local-user', sessionId: 'computer', workspaceId: 'w' };
await store.createWorkspace({
  expectedStoreId,
  id: 'w',
  name: 'Computer',
  rootUri: pathToFileURL(workspace).href,
});
await store.createSession({ ...ids, commandId: 'create', title: 'Computer test' });
const runtime = createRuntime({
  store,
  permissions: {
    authorize: async () => {
      throw Error('unexpected seed request');
    },
  },
});
await initializeLivePermissionFixture({ ...ids, profile, runtime, mode: 'full', trusted: true });
await runtime.close();
const { app, electron, serviceEntry } = await buildNativePermissionFixture(root, profile);
directoryLink(
  resolve(import.meta.dir, '../../../node_modules'),
  join(root, 'services', 'node_modules'),
);
if (live)
  execFileSync(
    electron,
    [
      '--import',
      join(serviceEntry, '..', 'workspace-loader.js'),
      '--input-type=module',
      '-e',
      "import {imageAssets} from '@kite-ai/agent/files';imageAssets()",
    ],
    { env: { ELECTRON_RUN_AS_NODE: '1', PATH: '/usr/bin:/bin' } },
  );
const file = `kite-${crypto.randomUUID()}.txt`;
const text = specialText;
const document = !live && mode !== 'click';
if (document) writeFileSync(join(workspace, file), '', { flag: 'wx' });
const input = {
  app: document ? 'TextEdit' : 'Calculator',
  description: document ? '填写并保存测试文稿' : '输入并检查 78',
  code: `
const status = await computer.status();
if(status.accessibility!=='granted') throw Error('accessibility_required');
await computer.launch();
${
  document
    ? `
const file=${JSON.stringify(file)},text=${JSON.stringify(text)};
if(${mode !== 'document'}){
  const opened=${mode === 'foreground' ? 'await computer.snapshot()' : 'await computer.open({file})'};
  const matching=(opened.windows??[{id:opened.window,title:opened.title}]).filter(w=>w.title===file);
  if(matching.length!==1) throw Error('window_missing');
  const windowId=matching[0].id;
  const before=await computer.snapshot({windowId});
  if(before.title!==file||before.fields.length!==1||before.fields[0].value!=='')throw Error('unexpected_document');
  const typed=await computer.setValue({windowId,state:before.state,file,name:before.fields[0].name,text});
  if(typed.fields[0].value!==text)throw Error('input_mismatch');
  const after=await computer.snapshot({windowId});
  if(after.fields[0].value!==text)throw Error('readback_mismatch');
  return await computer.save({windowId,file,state:after.state});
}
return await computer.open({file,text});
`
    : `
let v=await computer.snapshot();
if (!v.buttons || !v.values.includes('StandardInputView;value:0')) throw Error('unexpected_initial_state');
for (const [name,expected] of [['7','7'],['8','78']]) {
  if(v.buttons.filter(b=>b===name).length!==1) throw Error('ambiguous_button');
  v=await computer.click({windowId:v.window,state:v.state,name});
  console.log(v.values);
  if(!v.values.includes('StandardInputView;value:'+expected)) throw Error('unexpected_input');
}
return (await computer.snapshot({windowId:v.window})).values;
`
}
`,
};
let called = false,
  receipt = '';
const server = live
  ? undefined
  : Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          tools?: { function: { name: string } }[];
          messages: { role: string; content: string }[];
        };
        const task = body.messages.some(
          (m) => m.role === 'user' && String(m.content).includes('KITE_NATIVE_COMPUTER'),
        );
        const available = body.tools?.some((t) => t.function.name === 'computer_execute');
        console.log('model', task, available);
        const call = task && available && !called;
        if (call) {
          called = true;
          if (mode === 'foreground') {
            // The test supplies an already foreground document. The tool never activates it.
            execFileSync('/usr/bin/open', ['-a', 'TextEdit', join(workspace, file)]);
            await Bun.sleep(1000);
          }
        }
        const output = body.messages.filter((m) => m.role === 'tool').at(-1);
        if (output) {
          receipt = output.content;
          console.log('receipt', receipt.slice(0, 1550));
        }
        const delta = call
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: 'computer-call',
                  type: 'function',
                  function: { name: 'computer_execute', arguments: JSON.stringify(input) },
                },
              ],
            }
          : {
              content: task
                ? mode === 'save' && receipt.includes('"reason":"save_menu_unavailable"')
                  ? 'COMPUTER_FINISHED_SAVE_UNAVAILABLE'
                  : 'COMPUTER_FINISHED'
                : 'Computer test',
            };
        const chunk = (delta: unknown, finishReason: string | null) =>
          'data: ' +
          JSON.stringify({
            id: 'fixture',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'fixture',
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          }) +
          '\n\n';
        return new Response(
          `${chunk(delta, null) + chunk({}, call ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
try {
  const origin = server ? `http://127.0.0.1:${server.port}` : liveModel;
  if (!live)
    writeFileSync(
      ownedUserConfiguration(root).path,
      JSON.stringify({
        modelId: 'fixture',
        models: [
          {
            id: 'fixture',
            provider: 'compatible',
            model: 'fixture',
            baseURL: `${origin}/v1`,
            modelCapabilities: { contextWindowTokens: 1000000 },
          },
        ],
      }),
      { mode: 0o600, flag: 'wx' },
    );
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, 'native-computer-driver.fixture.ts')],
    outdir: root,
    naming: 'driver.mjs',
    target: 'node',
    packages: 'external',
  });
  if (!built.success) throw new AggregateError(built.logs);
  directoryLink(resolve(import.meta.dir, '../node_modules'), join(root, 'node_modules'));
  const runDriver = (mode?: string) =>
    Bun.spawn(
      [
        realpathSync(Bun.which('node')!),
        join(root, 'driver.mjs'),
        root,
        app,
        electron,
        origin,
        ...(mode ? [mode] : []),
        ...(vision ? ['--vision'] : []),
        ...(inspect ? ['--inspect-results'] : []),
      ],
      {
        stdout: 'inherit',
        stderr: 'inherit',
        env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', ...(live ? { HOME: homedir() } : {}) },
      },
    );
  assert.equal(await runDriver(remote).exited, 0);
  if (vision) {
    await verifyComputerRun(root, remote!, false, true);
  } else if (remote) {
    assert.equal(await runDriver('--reopen').exited, 0);
    // Reopen the isolated WAL after Electron releases its last connection.
    execFileSync('/usr/bin/sqlite3', [
      join(root, 'data', 'desktop', 'core.db'),
      'SELECT count(*) FROM execution;',
    ]);
    await verifyComputerRun(root, remote, inspect);
    verifyComputerFrames(root, inspect);
  } else {
    assert(called && receipt);
    if (document) console.log('disk', file, readFileSync(join(workspace, file), 'utf8') === text);
    if (mode === 'save' && receipt.includes('"reason":"save_menu_unavailable"')) {
      assert(receipt.includes('"attempted":false'));
      assert.equal(readFileSync(join(workspace, file)).length, 0);
      console.log('Background Save unavailable. No save claimed.');
    } else {
      assert(receipt.startsWith('{'), receipt);
      const { value, actions } = JSON.parse(receipt);
      assert.equal(actions, mode === 'click' ? 6 : mode === 'document' ? 3 : 7);
      if (document) {
        assert.equal(value.file, file);
        assert.equal(value.diskVerified, true);
        assert.equal(value.bytes, Buffer.byteLength(text));
        assert.deepEqual(readFileSync(join(workspace, file)), Buffer.from(text));
        if (mode === 'document') assert.equal(value.editorValue, text);
      } else assert(value.includes('StandardInputView;value:78'));
    }
  }
} finally {
  server?.stop(true);
}

import { pathToFileURL } from 'node:url';
import { UnifiedExecution } from '../../../src/execution';
import { ExecutionResources } from '../../../src/execution/resources';
import { createFileTools, createWorkspaceFiles } from '../../../src/files';
import { createWorkspaceSerialLocks } from '../../../src/resources';
import { openSqliteStore } from '../../../src/sqlite';

const store = await openSqliteStore({ dataRoot: process.env.TEST_DATA_ROOT!, profile: 'test' });
const expectedStoreId = (await store.getMetadata()).storeId;
await store.createWorkspace({
  expectedStoreId,
  id: 'w',
  rootUri: pathToFileURL(process.env.TEST_WORKSPACE!).href,
  name: 'fixture',
});
await store.createSession({
  expectedStoreId,
  commandId: 'create-crashed',
  sessionId: 'crashed',
  workspaceId: 'w',
  title: 'owned native Files recovery fixture',
  subjectId: 'user',
});
await store.acceptCommand({
  expectedStoreId,
  commandId: 'work',
  sessionId: 'crashed',
  subjectId: 'user',
  request: { kind: 'run.start', content: 'fixed harmless fixture' },
});
const owner = (await store.acquireSessionOwner('crashed', 'child'))!;
const run = await store.startRun({ expectedStoreId, owner, commandId: 'work', configuration: {} });
const locks = createWorkspaceSerialLocks({
  dataRoot: process.env.TEST_DATA_ROOT!,
  profile: 'test',
});
const execution = new UnifiedExecution({
  store,
  permissions: {
    async authorize() {
      return { allowed: true, revision: '0' };
    },
  },
  resources: new ExecutionResources(undefined, undefined, locks),
});
const scope = { run, owner, workspaceId: 'w', signal: new AbortController().signal };
const hold = () =>
  new Promise<never>(() => {
    setInterval(() => {}, 1000);
  });
const ready = (phase: string) =>
  console.log(JSON.stringify({ phase, owner, storeId: expectedStoreId, runId: run.id }));

const files = createWorkspaceFiles({ root: process.env.TEST_WORKSPACE! });
const write = createFileTools(files, {
  capture: {
    async before(input) {
      if (input.operation !== 'write' || input.path !== 'delivery.txt' || input.base !== null)
        throw new Error('unexpected_input');
      return 'bound-test-barrier';
    },
    async after(token, snapshot) {
      if (token !== 'bound-test-barrier' || snapshot.path !== 'delivery.txt')
        throw new Error('unexpected_publication');
      ready('actual_files_after_publish_before_ack');
      await hold();
    },
    async failed() {
      throw new Error('unexpected_file_failure');
    },
  },
}).find((tool) => tool.id === 'files.write')!;
try {
  const result = await execution.tool(
    scope,
    write,
    {
      id: 'call',
      name: 'files.write',
      arguments: JSON.stringify({
        path: 'delivery.txt',
        content: 'verified-native-write\r\n',
      }),
    },
    'step',
    'model-decision',
  );
  throw new Error(`files_capture_barrier_not_reached: ${result.outcome}: ${result.content}`);
} finally {
  await files.close();
  await locks.close();
  await store.close();
}

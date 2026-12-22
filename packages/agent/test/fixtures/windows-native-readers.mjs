// Run in Electron Node mode against the staged agent/sqlite.js entry.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import threads from 'node:worker_threads';

assert.equal(process.platform, 'win32');
assert.ok(process.versions.electron);
const hosts = new Set();
const ports = new Set();
const Original = threads.Worker;
threads.Worker = class extends Original {
  postMessage(value, ...args) {
    if (value?.reader) ports.add(value.reader);
    if (value?.reader && !hosts.has(this)) {
      hosts.add(this);
      this.once('exit', () => hosts.delete(this));
    }
    return super.postMessage(value, ...args);
  }
};
syncBuiltinESMExports();
const {
  openSqliteStore,
  createSqliteConversationReaders,
  createDesktopReadHost,
  createSqliteReadLane,
  remoteReader,
} = await import(pathToFileURL(resolve(process.argv[2])).href);
const home = realpathSync(mkdtempSync(resolve(tmpdir(), 'kite-native-readers-')));
const profile = { dataRoot: resolve(home, 'data'), profile: 'test' };
const writer = await openSqliteStore({
  ...profile,
  compactDesktopHistory: true,
  leanHistory: true,
});
const { storeId: expectedStoreId } = await writer.getMetadata();
const host = createDesktopReadHost();
const readers = createSqliteConversationReaders(writer, profile, () => {}, 60, host);
const bridge = new threads.MessageChannel();
bridge.port1.on('message', host.attach);
const detail = createSqliteReadLane(profile, expectedStoreId, undefined, {
  host: remoteReader((attachment) =>
    bridge.port2.postMessage(attachment, [attachment.reader, attachment.lifetime]),
  ),
});
try {
  const scope = { expectedStoreId, sessionId: 's' };
  await writer.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: 'file:///workspace',
    name: 'test',
  });
  await writer.createSession({
    ...scope,
    workspaceId: 'w',
    commandId: 'create',
    subjectId: 'owner',
    title: 'history',
  });
  await writer.acceptCommand({
    ...scope,
    commandId: 'work',
    subjectId: 'owner',
    request: { kind: 'run.start', content: 'original task' },
  });
  const owner = await writer.acquireSessionOwner('s', 'test-host');
  await writer.startRun({ expectedStoreId, owner, commandId: 'work', configuration: {} });
  const { session } = await writer.getView('s');
  const input = { ...scope, contextSelectionId: session.contextSelectionId, limit: 24 };
  const main = await readers.forSession('s'),
    child = await readers.children(),
    history = await readers.modelHistory('s');
  const snapshot = await writer.readConversationWindow(input);
  const context = await writer.getModelContext(scope);
  assert.ok(snapshot.messages.length && context.messages.length);
  const expectedState = await writer.getSessionState('s');
  const changes = {
    ...scope,
    afterCursor: '0',
    upperCursor: snapshot.snapshotCursor,
    upperSeq: session.nextSeq,
  };
  const verify = async () => {
    const [window, state, model, expanded] = await Promise.all([
      main.readConversationWindow(input),
      child.getSessionState('s'),
      history.getModelContext(scope),
      (await readers.estimates()).getExpandedContext(scope),
    ]);
    assert.deepEqual(window, snapshot);
    assert.deepEqual(await detail.store.getSessionState('s'), expectedState);
    assert.deepEqual(
      await main.listMessageChanges(changes),
      await writer.listMessageChanges(changes),
    );
    assert.deepEqual(
      await main.listSessionHistoryEntries('s', session.nextSeq, '0'),
      await writer.listSessionHistoryEntries('s', session.nextSeq, '0'),
    );
    assert.deepEqual(state, expectedState);
    assert.deepEqual(model, context);
    assert.deepEqual(expanded, await writer.getExpandedContext(scope));
    assert.equal(hosts.size, 1);
  };
  await verify();
  await assert.rejects(child.readConversationWindow({ ...input, childDispatchId: 'bad' }), {
    code: 'conversation_window_changed',
  });
  const abort = new AbortController();
  const send = threads.MessagePort.prototype.postMessage;
  let posted = false;
  threads.MessagePort.prototype.postMessage = function (value, ...args) {
    const result = send.call(this, value, ...args);
    if (value?.method === 'readConversationWindow' && !posted) {
      posted = true;
      abort.abort();
    }
    return result;
  };
  try {
    await assert.rejects(main.readConversationWindow(input, abort.signal), { name: 'AbortError' });
    assert.ok(posted);
  } finally {
    threads.MessagePort.prototype.postMessage = send;
  }
  await verify();
  const opened = ports.size;
  await wait(200);
  assert.equal(child === main, false);
  const lookup = {
    expectedStoreId,
    subjectId: 'owner',
    rootSessionId: 's',
    executionId: 'missing',
    limit: 1,
    includeSourceTool: true,
  };
  const before = ports.size;
  assert.deepEqual(
    await readers.readChildExecution(lookup),
    await writer.listBackgroundExecutions(lookup),
  );
  assert.equal(ports.size, before);
  assert.equal(detail.connected, true);
  await verify();
  assert.ok(ports.size > opened);
  // Drop the first admitted call with its host. Only a fresh port may retry it.
  let attempts = 0;
  threads.MessagePort.prototype.postMessage = function (value, ...args) {
    if (value?.method === 'readConversationWindow' && ++attempts === 1) {
      void [...hosts][0].terminate();
      return;
    }
    return send.call(this, value, ...args);
  };
  try {
    assert.deepEqual(await detail.store.readConversationWindow(input), snapshot);
    assert.equal(attempts, 2);
  } finally {
    threads.MessagePort.prototype.postMessage = send;
  }
  await verify();
  await writer.releaseSessionOwner(owner);
  console.log('native conversation and history readers passed');
} finally {
  await detail.store.close();
  bridge.port1.close();
  bridge.port2.close();
  await readers.close();
  await writer.close();
  assert.equal(hosts.size, 0);
  threads.Worker = Original;
  syncBuiltinESMExports();
}

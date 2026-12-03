import { expect, test } from 'bun:test';
import type { AgentClient, UserSkillCataloguePage } from '@kite-ai/client';
import { NativeCaller } from '../electron/native-caller';
import { decodeNativeRequest } from '../electron/native-ipc';
import { NativeSkillCatalogueReads } from '../electron/skill-catalogue-reads';
import type { NativeBridge, NativeEvent, NativeSkillsScope } from '../src/native-bridge';
import { readNativeSkillCatalogue } from '../src/native-skills';

const originalScope: NativeSkillsScope = {
  generation: 1,
  storeId: 'store',
};
const entries: UserSkillCataloguePage['entries'] = Array.from({ length: 301 }, (_, index) => ({
  id: `skill-${String(index).padStart(3, '0')}`,
  name: `Skill ${index}`,
  description: `原摘要 ${index}`,
  source: { scope: 'user', origin: 'configured' },
  version: 'a'.repeat(64),
  enabled: true,
  state: 'available',
  reason: null,
  requiredCapabilities: [],
  missingCapabilities: [],
}));
const page = (
  rows: UserSkillCataloguePage['entries'],
  complete = true,
): UserSkillCataloguePage => ({
  version: 1,
  storeId: 'store',
  scope: 'user',
  revision: 'b'.repeat(64),
  availability: 'available',
  reason: null,
  entries: rows,
  complete,
  nextAfterId: complete ? null : rows.at(-1)!.id,
});
const client = (listUserSkills: AgentClient['listUserSkills']) =>
  ({
    serverInfo: { capabilities: ['user_skill_catalogue'] },
    listUserSkills,
  }) as unknown as AgentClient;

test('document leases preserve Store, revision and skill identity, isolate closes and reject late or foreign content', async () => {
  let scope = { ...originalScope };
  const identity = { skillId: '技能🙂', skillVersion: 'a'.repeat(64), revision: 'b'.repeat(64) };
  const document = { ...identity, storeId: 'store', body: '# 正文' };
  const pending: { signal: AbortSignal; resolve: (value: typeof document) => void }[] = [];
  const owner = new NativeSkillCatalogueReads(
    {
      serverInfo: { capabilities: ['user_skill_document'] },
      readUserSkillDocument: async (input: { signal: AbortSignal }) =>
        new Promise((resolve) => pending.push({ signal: input.signal, resolve })),
    } as unknown as AgentClient,
    () => scope,
  );
  const first = owner.document({ ...identity, readId: 'first' });
  const second = owner.document({ ...identity, readId: 'second' });
  expect(pending[0]!.signal.aborted).toBe(true);
  owner.closeDocument('first');
  expect(pending[1]!.signal.aborted).toBe(false);
  pending[0]!.resolve(document);
  await expect(first).rejects.toMatchObject({ code: 'skill_catalogue_view_changed' });
  pending[1]!.resolve(document);
  expect((await second).document.body).toBe('# 正文');
  const foreign = owner.document({ ...identity, readId: 'foreign' });
  pending[2]!.resolve({ ...document, skillId: 'other' });
  await expect(foreign).rejects.toMatchObject({ code: 'skill_catalogue_identity_mismatch' });
  const late = owner.document({ ...identity, readId: 'late' });
  scope = { ...scope, generation: 2 };
  pending[3]!.resolve(document);
  await expect(late).rejects.toMatchObject({ code: 'skill_catalogue_view_changed' });
  const retired = owner.document({ ...identity, readId: 'reused' });
  owner.closeDocument('reused');
  const successor = owner.document({ ...identity, readId: 'reused' });
  pending[4]!.resolve(document);
  await expect(retired).rejects.toMatchObject({ code: 'skill_catalogue_view_changed' });
  expect(pending[5]!.signal.aborted).toBe(false);
  pending[5]!.resolve(document);
  expect((await successor).document.body).toBe('# 正文');
  const request = {
    method: 'settings.skills.document' as const,
    generation: 1,
    readId: 'read',
    ...identity,
  };
  expect(decodeNativeRequest(request)).toEqual(request);
  for (const patch of [
    { path: '/private' },
    { skillVersion: 'latest' },
    { revision: '' },
    { workspaceId: 'w' },
    { skillId: '' },
  ])
    expect(() => decodeNativeRequest({ ...request, ...patch })).toThrow('invalid_native_request');
  owner.release();
});
test('skill enablement IPC accepts a catalogue digest and rejects malformed or workspace-scoped writes', () => {
  const request = {
    method: 'settings.skills.setEnabled' as const,
    generation: 1,
    expectedStoreId: 'store',
    skillId: 'user-skill.find-skills',
    revision: 'b'.repeat(64),
    enabled: false,
  };
  expect(decodeNativeRequest(request)).toEqual(request);
  for (const patch of [
    { revision: 1 },
    { revision: 'latest' },
    { skillId: '../outside' },
    { enabled: 'false' },
    { workspaceId: 'w' },
    { expectedStoreId: '' },
  ])
    expect(() => decodeNativeRequest({ ...request, ...patch })).toThrow('invalid_native_request');
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('marketplace IPC accepts keywords, public repositories and versioned user skills without filesystem inputs', () => {
  const search = { method: 'settings.skills.search' as const, generation: 1, query: 'react 性能' };
  const install = {
    method: 'settings.skills.install' as const,
    generation: 1,
    selection: { source: 'vercel-labs/skills', skillId: 'find-skills' },
  };
  expect(decodeNativeRequest(search)).toEqual(search);
  expect(decodeNativeRequest(install)).toEqual(install);
  const uninstall = {
    method: 'settings.skills.uninstall' as const,
    generation: 1,
    selection: { skillId: 'user-skill.find-skills', skillVersion: 'a'.repeat(64) },
  };
  expect(decodeNativeRequest(uninstall)).toEqual(uninstall);
  for (const selection of [
    { ...uninstall.selection, skillId: 'computer-use' },
    { ...uninstall.selection, skillId: 'user-skill.computer-use' },
    { ...uninstall.selection, skillId: 'user-skill.../find-skills' },
    { ...uninstall.selection, skillVersion: 'latest' },
    { ...uninstall.selection, path: '/tmp/skills' },
  ])
    expect(() => decodeNativeRequest({ ...uninstall, selection })).toThrow(
      'invalid_skill_marketplace_selection',
    );
  for (const query of ['', 'a', 'x'.repeat(101), 'react\nvue', ' react '])
    expect(() => decodeNativeRequest({ ...search, query })).toThrow(
      'invalid_skill_marketplace_query',
    );
  for (const selection of [
    { ...install.selection, source: 'https://github.com/vercel-labs/skills' },
    { ...install.selection, source: 'example/..' },
    { ...install.selection, skillId: '../find-skills' },
    { ...install.selection, skillId: 'aux' },
    { ...install.selection, skillId: 'computer-use' },
    { ...install.selection, path: '/tmp/skills' },
  ])
    expect(() => decodeNativeRequest({ ...install, selection })).toThrow(
      'invalid_skill_marketplace_selection',
    );
  expect(() => decodeNativeRequest({ ...install, workspaceId: 'w' })).toThrow(
    'invalid_native_request',
  );
});

test('marketplace requests use the attached generation independently of workspace refresh', async () => {
  const install = deferred<{ status: 'installed'; name: string }>();
  const uninstall = deferred<{ status: 'uninstalled'; skillId: string }>();
  const events: NativeEvent[] = [];
  const searches: { signal: AbortSignal; response: ReturnType<typeof deferred<[]>> }[] = [];
  const caller = Object.assign(Object.create(NativeCaller.prototype), {
    generation: 2,
    closed: false,
    emit: (event: NativeEvent) => events.push(event),
    controller: { snapshot: { workspaceUnavailable: true } },
    refreshing: deferred<void>().promise,
    skillMarketplace: {
      search(_query: string, signal: AbortSignal) {
        const response = deferred<[]>();
        searches.push({ signal, response });
        return response.promise;
      },
      install: () => install.promise,
      uninstall: () => uninstall.promise,
    },
  }) as NativeCaller;
  const search = { method: 'settings.skills.search' as const, generation: 2, query: 'find' };
  const first = caller.invoke(search).catch((error: unknown) => error);
  const second = caller.invoke({ ...search, query: 'search' });
  expect(searches[0]?.signal.aborted).toBe(true);
  searches[0]?.response.resolve([]);
  expect(await first).toMatchObject({ code: 'skill_marketplace_unavailable' });
  searches[1]?.response.resolve([]);
  expect(await second).toEqual({ kind: 'settings.skills.search', results: [] });

  const request = {
    method: 'settings.skills.install' as const,
    generation: 2,
    selection: { source: 'vercel-labs/skills', skillId: 'find-skills' },
  };
  const installing = caller.invoke(request);
  const removal = {
    method: 'settings.skills.uninstall' as const,
    generation: 2,
    selection: { skillId: 'user-skill.find-skills', skillVersion: 'a'.repeat(64) },
  };
  await expect(caller.invoke(removal)).rejects.toMatchObject({
    code: 'skill_marketplace_mutation_busy',
  });
  await expect(caller.invoke(request)).rejects.toMatchObject({
    code: 'skill_marketplace_install_busy',
  });
  await expect(caller.invoke({ ...request, generation: 1 })).rejects.toMatchObject({
    code: 'native_generation_changed',
  });
  const result = { status: 'installed', name: 'find-skills' } as const;
  install.resolve(result);
  expect(await installing).toEqual({ kind: 'settings.skills.install', result });
  const removing = caller.invoke(removal);
  await expect(caller.invoke(request)).rejects.toMatchObject({
    code: 'skill_marketplace_install_busy',
  });
  const removed = { status: 'uninstalled', skillId: removal.selection.skillId } as const;
  uninstall.resolve(removed);
  expect(await removing).toEqual({ kind: 'settings.skills.uninstall', result: removed });
  expect(events).toEqual([
    { generation: 2, kind: 'changed' },
    { generation: 2, kind: 'changed' },
  ]);
});

test('Main owns fixed-revision user pagination without a Session, Workspace or total cap', async () => {
  const calls: Parameters<AgentClient['listUserSkills']>[0][] = [];
  const reads = new NativeSkillCatalogueReads(
    client(async (options) => {
      calls.push(options);
      const start = options.afterId
        ? entries.findIndex((item) => item.id === options.afterId) + 1
        : 0;
      return page(entries.slice(start, start + 37), start + 37 >= entries.length);
    }),
    () => originalScope,
  );
  const bridge = {
    request: async (request) => {
      switch (request.method) {
        case 'settings.skills.open':
          return reads.open(request);
        case 'settings.skills.next':
          return reads.next(request.readId);
        case 'settings.skills.close':
          reads.close(request.readId);
          return null;
        default:
          throw Error('unexpected_business_operation');
      }
    },
  } as NativeBridge;
  const all = await readNativeSkillCatalogue({
    bridge,
    scope: originalScope,
    signal: new AbortController().signal,
    isCurrent: () => true,
  });
  expect(all.entries).toEqual(entries);
  expect(all.complete).toBe(true);
  expect(all.nextAfterId).toBeNull();
  expect(calls).toHaveLength(9);
  expect(
    calls.every((call) => call.storeId === originalScope.storeId && call.byteLimit === 1048576),
  ).toBe(true);
  expect(calls.slice(1).every((call) => call.revision === all.revision && call.afterId)).toBe(true);
  expect(calls.every((call) => call.signal?.aborted)).toBe(true);
  await expect(reads.next('expired')).rejects.toMatchObject({
    code: 'skill_catalogue_read_missing',
  });
});

test('close during a pending controller refresh aborts the user read and stale generations cannot reopen', async () => {
  const refresh = deferred<void>(),
    response = deferred<UserSkillCataloguePage>();
  let scope = { ...originalScope },
    signal: AbortSignal | undefined,
    getCount = 0;
  const reads = new NativeSkillCatalogueReads(
    client(async (options) => {
      getCount++;
      signal = options.signal;
      return response.promise;
    }),
    () => scope,
  );
  const caller = Object.assign(Object.create(NativeCaller.prototype), {
    generation: 1,
    closed: false,
    controller: { snapshot: null },
    refreshing: refresh.promise,
    skills: reads,
  }) as NativeCaller;
  const opened = caller.invoke({
    method: 'settings.skills.open',
    generation: 1,
    readId: 'original',
  });
  const rejected = opened.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(getCount).toBe(1);
  await caller.invoke({ method: 'settings.skills.close', generation: 1, readId: 'original' });
  expect(signal?.aborted).toBe(true);
  scope = { ...scope, generation: 2, storeId: 'other' };
  Object.assign(caller, { generation: 2 });
  refresh.resolve();
  response.resolve(page(entries.slice(0, 1)));
  expect(await rejected).toMatchObject({ code: 'skill_catalogue_view_changed' });
  expect(getCount).toBe(1);
  await expect(
    caller.invoke({
      method: 'settings.skills.open',
      generation: 1,
      readId: 'late',
    }),
  ).rejects.toMatchObject({ code: 'native_generation_changed' });
  expect(getCount).toBe(1);
});

test('refresh replaces only its own lease; old close and a late page cannot change the new facts', async () => {
  const late = deferred<UserSkillCataloguePage>();
  let request = 0;
  const signals: AbortSignal[] = [];
  const reads = new NativeSkillCatalogueReads(
    client(async (options) => {
      signals.push(options.signal!);
      request++;
      return request === 1 ? late.promise : page(entries.slice(0, 1));
    }),
    () => originalScope,
  );
  const first = reads.open({ readId: 'old' });
  const rejected = first.then(
    () => undefined,
    (error: unknown) => error,
  );
  const next = await reads.open({ readId: 'new' });
  reads.close('old');
  expect(signals[0]?.aborted).toBe(true);
  expect(signals[1]?.aborted).toBe(false);
  expect(next.readId).toBe('new');
  late.resolve(page(entries));
  expect(await rejected).toMatchObject({ code: 'skill_catalogue_view_changed' });
  await expect(reads.next('new')).rejects.toMatchObject({ code: 'skill_catalogue_read_complete' });
  reads.close('new');
  expect(signals[1]?.aborted).toBe(true);
});

test('store replacement, wrong revision and an oversized public page reject locally instead of publishing a prefix', async () => {
  let scope = { ...originalScope },
    count = 0;
  const reads = new NativeSkillCatalogueReads(
    client(async () => {
      count++;
      return count === 1
        ? page(entries.slice(0, 1), false)
        : { ...page(entries.slice(1, 2)), revision: 'c'.repeat(64) };
    }),
    () => scope,
  );
  await reads.open({ readId: 'reset' });
  scope = { ...scope, storeId: 'replacement' };
  await expect(reads.next('reset')).rejects.toMatchObject({ code: 'skill_catalogue_view_changed' });
  expect(count).toBe(1);
  scope = { ...originalScope };
  await reads.open({ readId: 'revision' });
  // A separate fixed-revision lease receives two individually valid public pages.
  count = 0;
  await reads.open({ readId: 'changed' });
  await expect(reads.next('changed')).rejects.toMatchObject({ code: 'skill_catalogue_changed' });
  const large = new NativeSkillCatalogueReads(
    client(async () =>
      page(entries.slice(0, 90).map((entry) => ({ ...entry, description: '雪'.repeat(4096) }))),
    ),
    () => originalScope,
  );
  await expect(large.open({ readId: 'large' })).rejects.toMatchObject({
    code: 'skill_catalogue_page_too_large',
  });
});

test('closed global Skills IPC accepts read handles, never Session, Workspace, workflow or filesystem authority', () => {
  const open = {
    method: 'settings.skills.open' as const,
    generation: 1,
    readId: 'read',
  };
  expect(decodeNativeRequest(open)).toEqual(open);
  for (const patch of [
    { workspaceId: 'other' },
    { sessionId: 'other' },
    { workflow: 'manual' },
    { storeId: 'other' },
    { path: '/private' },
    { viewSelection: '2' },
    { viewSelection: 0 },
    { historyEpoch: -1 },
    { readId: 'a/b' },
  ])
    expect(() => decodeNativeRequest({ ...open, ...patch })).toThrow('invalid_native_request');
  for (const method of ['settings.skills.next', 'settings.skills.close'] as const) {
    expect(decodeNativeRequest({ method, generation: 1, readId: 'read' })).toEqual({
      method,
      generation: 1,
      readId: 'read',
    });
    expect(() =>
      decodeNativeRequest({ method, generation: 1, readId: 'read', revision: 'b'.repeat(64) }),
    ).toThrow('invalid_native_request');
  }
});

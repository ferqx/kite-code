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

test('only versioned user skills can be removed and no source selection is accepted', () => {
  const uninstall = {
    method: 'settings.skills.uninstall' as const,
    generation: 1,
    selection: { skillId: 'user-skill.find-skills', skillVersion: 'a'.repeat(64) },
  };
  expect(decodeNativeRequest(uninstall)).toEqual(uninstall);
  for (const method of ['settings.skills.openFile', 'settings.skills.reveal'] as const) {
    const request = { ...uninstall, method };
    expect(decodeNativeRequest(request)).toEqual(request);
    expect(() =>
      decodeNativeRequest({ ...request, selection: { ...request.selection, path: '/other' } }),
    ).toThrow();
  }
  for (const selection of [
    { ...uninstall.selection, skillId: 'browser-use' },
    { ...uninstall.selection, skillId: 'computer-use' },
    { ...uninstall.selection, skillId: 'user-skill.browser-use' },
    { ...uninstall.selection, skillId: 'user-skill.computer-use' },
    { ...uninstall.selection, skillId: 'user-skill.../find-skills' },
    { ...uninstall.selection, skillVersion: 'latest' },
    { ...uninstall.selection, path: '/tmp/skills' },
  ])
    expect(() => decodeNativeRequest({ ...uninstall, selection })).toThrow(
      'invalid_skill_marketplace_selection',
    );
  expect(() => decodeNativeRequest({ ...uninstall, workspaceId: 'other' })).toThrow(
    'invalid_native_request',
  );
});

test('file actions dispatch to the current host without mutating the catalogue', async () => {
  const calls: unknown[] = [];
  const caller = Object.assign(Object.create(NativeCaller.prototype), {
    generation: 2,
    closed: false,
    controller: { snapshot: { workspaceUnavailable: true } },
    refreshing: deferred<void>().promise,
    skillMarketplace: {
      showDocument: async (...args: unknown[]) => {
        calls.push(args);
      },
    },
  }) as NativeCaller;
  const selection = { skillId: 'user-skill.find-skills', skillVersion: 'a'.repeat(64) };
  for (const method of ['settings.skills.openFile', 'settings.skills.reveal'] as const) {
    await expect(caller.invoke({ method, generation: 1, selection })).rejects.toMatchObject({
      code: 'native_generation_changed',
    });
    expect(await caller.invoke({ method, generation: 2, selection })).toBeNull();
  }
  expect(calls).toEqual([
    [selection, false],
    [selection, true],
  ]);
});

test('uninstall remains bound to the attached generation and blocks concurrent writes', async () => {
  const uninstall = deferred<{ status: 'uninstalled'; skillId: string }>();
  const events: NativeEvent[] = [];
  const caller = Object.assign(Object.create(NativeCaller.prototype), {
    generation: 2,
    closed: false,
    emit: (event: NativeEvent) => events.push(event),
    controller: { snapshot: { workspaceUnavailable: true } },
    refreshing: deferred<void>().promise,
    skillMarketplace: {
      uninstall: () => uninstall.promise,
    },
  }) as NativeCaller;
  const removal = {
    method: 'settings.skills.uninstall' as const,
    generation: 2,
    selection: { skillId: 'user-skill.find-skills', skillVersion: 'a'.repeat(64) },
  };
  await expect(caller.invoke({ ...removal, generation: 1 })).rejects.toMatchObject({
    code: 'native_generation_changed',
  });
  const removing = caller.invoke(removal);
  await expect(caller.invoke(removal)).rejects.toMatchObject({
    code: 'skill_marketplace_mutation_busy',
  });
  const removed = { status: 'uninstalled', skillId: removal.selection.skillId } as const;
  uninstall.resolve(removed);
  expect(await removing).toEqual({ kind: 'settings.skills.uninstall', result: removed });
  expect(events).toEqual([{ generation: 2, kind: 'changed' }]);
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

test('project skills use registered names, exclude empty and personal entries and isolate failures', async () => {
  const caller = Object.assign(Object.create(NativeCaller.prototype), {
    generation: 2,
    closed: false,
    controller: {},
    workspaceDisplayNames: new Map([['one', 'Renamed']]),
    directory: {
      storeId: 'store',
      workspaces: ['one', 'empty', 'broken'].map((id) => ({ id, name: id })),
    },
    client: {
      serverInfo: { storeId: 'store' },
      listAllSkills: async (id: string) => {
        if (id === 'broken') throw Error();
        return {
          availability: 'available',
          revision: 'a'.repeat(64),
          entries: [
            entries[0],
            { ...entries[0], source: { scope: 'project' }, enabled: id === 'one' },
          ],
        };
      },
    },
  }) as NativeCaller;
  const request = decodeNativeRequest({
    method: 'settings.skills.projects',
    generation: 2,
    expectedStoreId: 'store',
  });
  expect(await caller.invoke(request)).toEqual({
    kind: 'settings.skills.projects',
    projects: [
      {
        id: 'one',
        name: 'Renamed',
        revision: 'a'.repeat(64),
        entries: [{ enabled: true, id: entries[0]!.id, name: 'Skill 0', detail: '原摘要 0' }],
      },
    ],
  });
});

test('project removal checks the preview identity, configuration receipt and directory before trash', async () => {
  const { mkdtempSync, realpathSync, writeFileSync, rmSync, mkdirSync, existsSync, renameSync } =
    await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { pathToFileURL } = await import('node:url');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-skill-remove-')));
  try {
    const folder = join(root, 'guide');
    mkdirSync(folder);
    const file = join(folder, 'SKILL.md');
    writeFileSync(file, 'Original');
    let writes = 0;
    let version: string | null = null;
    let failTrash = true;
    let shared = false;
    let location = 'guide';
    let etag = 'before';
    const revision = 'a'.repeat(64);
    const caller = Object.assign(Object.create(NativeCaller.prototype), {
      generation: 2,
      closed: false,
      controller: {},
      settingsMutations: { tail: Promise.resolve() },
      directory: { storeId: 'store', workspaces: [{ id: 'w', rootUri: pathToFileURL(root).href }] },
      invalidatePromptReferences() {},
      trashProjectSkill: async (path: string) => {
        if (failTrash) throw Error('trash unavailable');
        renameSync(path, join(root, 'trash'));
      },
      client: {
        serverInfo: { storeId: 'store' },
        getConfiguration: async () => ({
          etag,
          raw: {
            skillSources: [
              { id: 'guide', path: location },
              ...(shared ? [{ id: 'another', path: 'guide/SKILL.md' }] : []),
            ],
          },
        }),
        listAllSkills: async () => ({
          availability: 'available',
          revision,
          entries: [{ id: 'guide', source: { scope: 'project' }, state: 'disabled', version }],
        }),
        patchConfiguration: async (scope: string, input: { operations: unknown }) => {
          expect(scope).toBe('workspace');
          expect(input.operations).toEqual([{ kind: 'remove', path: ['skillSources', 0] }]);
          writes++;
          etag = 'after';
          return { state: 'applied', receipt: { etag } };
        },
      },
    }) as NativeCaller;
    const base = {
      generation: 2,
      expectedStoreId: 'store',
      workspaceId: 'w',
      skillId: 'guide',
      revision,
    };
    const preview = async () => {
      const result = await caller.invoke(
        decodeNativeRequest({ ...base, method: 'settings.skills.project.document' }),
      );
      if (!result || !('folderLabel' in result)) throw Error('no preview');
      expect(result.folderLabel).toBe(location);
      return result.target;
    };
    const remove = (target: string) =>
      caller.invoke(
        decodeNativeRequest({
          ...base,
          method: 'settings.skills.project.change',
          operation: 'remove',
          target,
        }),
      );
    await expect(preview()).rejects.toMatchObject({ code: 'skill_catalogue_changed' });
    version = new Bun.CryptoHasher('sha256').update('Original').digest('hex');
    location = '.';
    writeFileSync(join(root, 'SKILL.md'), 'Original');
    await expect(remove(await preview())).rejects.toMatchObject({
      code: 'skill_marketplace_unsafe_directory',
    });
    expect(writes).toBe(0);
    location = 'guide';
    const stale = await preview();
    writeFileSync(file, 'Updated');
    await expect(remove(stale)).rejects.toMatchObject({ code: 'skill_catalogue_changed' });
    version = new Bun.CryptoHasher('sha256').update('Updated').digest('hex');
    shared = true;
    await expect(remove(await preview())).rejects.toMatchObject({
      code: 'skill_marketplace_unsafe_directory',
    });
    expect(writes).toBe(0);
    shared = false;
    expect(await remove(await preview())).toEqual({ kind: 'settings.skills.project.retained' });
    expect(existsSync(file)).toBe(true);
    failTrash = false;
    expect(await remove(await preview())).toBeNull();
    expect(existsSync(file)).toBe(false);
    expect(existsSync(join(root, 'trash', 'SKILL.md'))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('automatic project skills preview and trash without registration, and persist an explicit switch', async () => {
  const { mkdirSync, mkdtempSync, realpathSync, writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { pathToFileURL } = await import('node:url');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-auto-skill-')));
  try {
    const folder = join(root, '.kite-code', 'skills', 'guide');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'SKILL.md'), 'Guide');
    const version = new Bun.CryptoHasher('sha256').update('Guide').digest('hex');
    const revision = 'a'.repeat(64);
    const base = {
      generation: 2,
      expectedStoreId: 'store',
      workspaceId: 'w',
      skillId: 'guide',
      revision,
    };
    const writes: unknown[] = [];
    const trashed: string[] = [];
    const caller = Object.assign(Object.create(NativeCaller.prototype), {
      generation: 2,
      closed: false,
      controller: {},
      settingsMutations: { tail: Promise.resolve() },
      directory: { storeId: 'store', workspaces: [{ id: 'w', rootUri: pathToFileURL(root).href }] },
      invalidatePromptReferences() {},
      trashProjectSkill: async (path: string) => {
        trashed.push(path);
      },
      client: {
        serverInfo: { storeId: 'store' },
        getConfiguration: async () => ({ etag: 'before', raw: {} }),
        listAllSkills: async () => ({
          availability: 'available',
          revision,
          entries: [
            {
              id: 'guide',
              source: { scope: 'project', origin: '.kite-code' },
              state: 'available',
              version,
            },
          ],
        }),
        patchConfiguration: async (_scope: string, input: { operations: unknown }) => {
          writes.push(input.operations);
          return { state: 'applied', receipt: { etag: 'after' } };
        },
      },
    }) as NativeCaller;
    const preview = await caller.invoke(
      decodeNativeRequest({ ...base, method: 'settings.skills.project.document' }),
    );
    if (!preview || !('folderLabel' in preview)) throw Error('no preview');
    expect(preview.body).toBe('Guide');
    const change = { ...base, method: 'settings.skills.project.change' };
    await caller.invoke(
      decodeNativeRequest({ ...change, operation: 'remove', target: preview.target }),
    );
    expect(trashed).toEqual([folder]);
    expect(writes).toEqual([]);
    await caller.invoke(decodeNativeRequest({ ...change, operation: 'disable' }));
    expect(writes).toEqual([
      [
        {
          kind: 'set',
          path: ['skillSources', 0],
          value: { id: 'guide', path: '.kite-code/skills/guide', enabled: false },
        },
      ],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('project reads reuse unchanged roots, isolate failures and distinguish confirmed removal', async () => {
  const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { pathToFileURL } = await import('node:url');
  const root = mkdtempSync(join(tmpdir(), 'kite-project-sync-'));
  try {
    const roots = [{ id: 'one', name: 'One', rootUri: pathToFileURL(root).href }];
    const reads: string[] = [];
    let mode = 'ok';
    const caller = Object.assign(Object.create(NativeCaller.prototype), {
      generation: 2,
      closed: false,
      controller: {},
      workspaceDisplayNames: new Map(),
      directory: { storeId: 'store', workspaces: roots },
      client: {
        serverInfo: { storeId: 'store' },
        listAllSkills: async (id: string) => {
          reads.push(id);
          if (mode === 'failed') throw Error('offline');
          if (mode === 'unavailable') return { availability: 'unavailable' };
          return {
            availability: 'available',
            revision: 'a'.repeat(64),
            entries: mode === 'empty' ? [] : [{ ...entries[0], source: { scope: 'project' } }],
          };
        },
      },
    }) as NativeCaller;
    const read = async (refreshWorkspace?: string) => {
      const result = await caller.invoke(
        decodeNativeRequest({
          method: 'settings.skills.projects',
          generation: 2,
          expectedStoreId: 'store',
          ...(refreshWorkspace ? { refreshWorkspace } : {}),
        }),
      );
      if (!result || !('projects' in result)) throw Error();
      return result.projects.map((g) => g.id);
    };
    expect(await read()).toEqual(['one']);
    roots.push({ id: 'two', name: 'Two', rootUri: pathToFileURL(join(root, 'other')).href });
    expect(await read()).toEqual(['one', 'two']);
    expect(reads).toEqual(['one', 'two']);
    mkdirSync(join(root, '.kite-code', 'skills', 'guide'), { recursive: true });
    expect(await read()).toEqual(['one', 'two']);
    expect(reads.splice(2)).toEqual(['one']);
    mkdirSync(join(root, '.kite-code'), { recursive: true });
    writeFileSync(join(root, '.kite-code', 'kite-code.jsonc'), '{}');
    mode = 'failed';
    expect(await read()).toEqual(['one', 'two']);
    expect(reads).toEqual(['one', 'two', 'one']);
    mode = 'unavailable';
    await expect(read('one')).rejects.toThrow();
    expect(await read()).toEqual(['one', 'two']);
    mode = 'empty';
    expect(await read()).toEqual(['two']);
    roots.pop();
    expect(await read()).toEqual([]);
    mode = 'ok';
    expect(await read('one')).toEqual(['one']);
    const last = roots.pop()!;
    expect(await read()).toEqual([]);
    roots.push(last);
    mode = 'empty';
    expect(await read()).toEqual([]);
    expect(() =>
      decodeNativeRequest({
        method: 'settings.skills.projects',
        generation: 2,
        expectedStoreId: 'store',
        refreshWorkspace: '../other',
      }),
    ).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

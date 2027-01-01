import { expect, setSystemTime, test } from 'bun:test';
import { createBrowserGrantRequestId } from '../../../service/src/desktop-browser-authorization';
import {
  type BrowserPagePort,
  NativeBrowserPageHost,
  serializeBrowserPageFailure,
} from '../../electron/browser-page-host';

type Grant = {
  requestId: string;
  state: 'question' | 'ready' | 'committed' | 'cancelled' | 'expired';
  page: { kind: 'existing' | 'new'; id?: string; title: string; url: string };
  expiresAt: number;
  consumed?: boolean;
  requireExisting?: true;
};
const scope = { storeId: 'store', sessionId: 'session' };
const retainedIdentity = (host: NativeBrowserPageHost, pageId: string) => ({
  pageId,
  incarnation: host.state(pageId)!.incarnation,
});
function fixture(
  closeOwnedTab?: BrowserPagePort['closeOwnedTab'],
  management?: {
    confirmWebMcp?: (origin: string, signal: AbortSignal) => Promise<boolean>;
    manage?: BrowserPagePort['manage'];
    webMcp?: BrowserPagePort['webMcp'];
  },
) {
  const host = new NativeBrowserPageHost();
  let selected = { ...scope, generation: 1, viewSelection: 1 };
  const pages = new Map<string, { title: string; url: string; attached: number; remove(): void }>();
  const created: string[] = [],
    closed: string[] = [];
  const sent: { id: string; method: string }[] = [];
  const add = (id: string, owner = scope, url = 'https://example.test/destination') => {
    const row = {
      title: `Page ${id}`,
      url,
      attached: 0,
      onAttach: undefined as (() => void) | undefined,
      remove() {},
    };
    const port: BrowserPagePort = {
      id,
      scope: owner,
      alive: () => pages.has(id),
      closeOwnedTab,
      manage: management?.manage,
      webMcp: management?.webMcp,
      attach() {
        row.attached++;
        row.onAttach?.();
      },
      detach: () => true,
      send: async (method) => {
        sent.push({ id, method });
        return {};
      },
      typingCursor: async () => null,
      onEvent: () => () => {},
      decorate() {},
      changed() {},
      capture: async () => ({}),
      captureMeta: () => ({}),
    };
    row.remove = host.add(port);
    pages.set(id, row);
    return row;
  };
  const dispose = host.configureGrantContext({
    selectedScope: () => selected,
    confirmWebMcp: management?.confirmWebMcp,
    describe: (id) => pages.get(id),
    create(id, owner) {
      created.push(id);
      add(id, owner, '');
    },
    close(id) {
      const page = pages.get(id);
      page?.remove();
      pages.delete(id);
      closed.push(id);
    },
  });
  const prepare = (
    requestId: string = createBrowserGrantRequestId(),
    browserId = 'open',
    fields: Record<string, unknown> = {},
  ) =>
    host.request({
      op: 'prepareGrant',
      requestId,
      ...scope,
      executionId: 'original-tool',
      browserId,
      url: 'https://example.test/destination',
      ...fields,
    }) as Promise<Grant>;
  const inspect = (requestId: string) =>
    host.request({ op: 'inspectGrant', requestId }) as Promise<Grant>;
  const commitAuthorized = (
    requestId: string,
    authorizationDigest = 'a'.repeat(64),
    executionId = 'original-tool',
  ) =>
    host.request({
      op: 'commitGrant',
      requestId,
      executionId,
      authorizationDigest,
    }) as Promise<Grant>;
  const cancel = (requestId: string) =>
    host.request({ op: 'cancelGrant', requestId }) as Promise<Grant>;
  const acquire = (grantId?: string, browserId = 'open') =>
    host.request({
      op: 'acquire',
      ...scope,
      executionId: 'browser-job',
      browserId,
      ...(grantId ? { grantId, grantExecutionId: 'original-tool' } : {}),
    });
  return {
    host,
    pages,
    created,
    closed,
    sent,
    add,
    prepare,
    inspect,
    commitAuthorized,
    cancel,
    acquire,
    dispose,
    get selected() {
      return selected;
    },
    set selected(value) {
      selected = value;
    },
  };
}

const existingFields = (f: ReturnType<typeof fixture>) => ({
  requireExisting: true,
  existingPage: {
    pageId: 'retained',
    incarnation: f.host.state('retained')?.incarnation ?? '00000000-0000-4000-8000-000000000000',
  },
});

test('a trusted retained identity selects the original hidden page among duplicate URLs', async () => {
  const f = fixture();
  try {
    const original = f.add('original', scope, 'https://example.test/destination');
    const existingPage = retainedIdentity(f.host, 'original');
    const other = f.add('other', scope, 'https://example.test/destination');
    f.host.present('other', true);
    f.selected = { ...f.selected, sessionId: 'background-b', viewSelection: 2 };
    const grant = await f.prepare(createBrowserGrantRequestId(), 'new-run', {
      requireExisting: true,
      existingPage,
    });
    expect(grant.page.id).toBe('original');
    await f.commitAuthorized(grant.requestId);
    const acquired = await f.acquire(grant.requestId, 'new-run');
    expect(acquired).toMatchObject(existingPage);
    expect(original.attached).toBe(1);
    expect(other.attached).toBe(0);
    expect(f.created).toEqual([]);
    expect(f.sent).toEqual([]);
  } finally {
    f.dispose();
  }
});

test('a close belongs to a fresh explicit task tab, needs current consent and proves destruction', async () => {
  for (const mode of [
    'existing',
    'implicit',
    'cancel',
    'navigate',
    'unproven',
    'confirmed',
  ] as const) {
    let confirmations = 0,
      sent = 0;
    let pageId = '';
    const f = fixture(async (origin, current, beforeClose) => {
      confirmations++;
      expect(origin).toBe('https://example.test');
      expect(current()).toBe(true);
      if (mode === 'cancel') return false;
      if (mode === 'navigate') f.host.navigate(pageId);
      beforeClose();
      sent++;
      if (mode === 'confirmed') {
        f.pages.get(pageId)!.remove();
        f.pages.delete(pageId);
      }
      return true;
    });
    try {
      if (mode === 'existing') f.add('user');
      const explicit = mode !== 'existing' && mode !== 'implicit';
      const grant = await f.prepare(undefined, 'open', {
        taskRunId: 'task',
        ...(explicit ? { newPage: true } : {}),
      });
      await f.commitAuthorized(grant.requestId);
      const acquired = (await f.acquire(grant.requestId)) as {
        pageId: string;
        leaseId: string;
        navigation: number;
        incarnation: string;
      };
      const { leaseId, navigation, incarnation } = acquired;
      pageId = acquired.pageId;
      f.pages.get(pageId)!.url = 'https://example.test/destination';
      await f.host.request({ op: 'confirm', leaseId });
      const input = { op: 'closeOwnedTab', leaseId, expectedNavigation: navigation };
      if (mode === 'confirmed') {
        expect(await f.host.request(input)).toEqual({
          closure: { kind: 'page_destroyed', leaseId, pageId, incarnation },
        });
        await expect(f.host.request(input)).rejects.toThrow('browser_page_closed');
        expect(
          await f.host.request({ op: 'release', leaseId, channelRevoked: true }),
        ).toMatchObject({ confirmed: true, detached: true });
      } else {
        const error = await f.host.request(input).catch((error: unknown) => error);
        expect(serializeBrowserPageFailure(error, input)?.kind).toBe(
          mode === 'unproven' ? 'effect_unknown' : 'not_dispatched',
        );
        expect(f.pages.has(pageId)).toBe(true);
      }
      expect(confirmations).toBe(explicit ? 1 : 0);
      expect(sent).toBe(mode === 'unproven' || mode === 'confirmed' ? 1 : 0);
    } finally {
      f.dispose();
    }
  }
});

test('site tool activation is distinct from site consent and cannot outlive a changed selection', async () => {
  for (const mode of [
    'deny',
    'switched',
    'ordinary',
    'changed-before-dispatch',
    'accepted',
  ] as const) {
    let confirmations = 0,
      dispatched = 0;
    const f = fixture(undefined, {
      async confirmWebMcp(origin) {
        expect(origin).toBe('https://example.test');
        confirmations++;
        if (mode === 'switched') f.selected = { ...f.selected, viewSelection: 2 };
        return mode !== 'deny';
      },
      async webMcp(current, _signal, allowed) {
        expect(current()).toBe(true);
        return { invocable: allowed };
      },
      async manage(_request, _origin, current, mark) {
        expect(current()).toBe(true);
        if (mode === 'changed-before-dispatch') f.selected = { ...f.selected, viewSelection: 2 };
        mark();
        dispatched++;
        return { status: 'pending' };
      },
    });
    try {
      const grant = await f.prepare(undefined, 'open', {
        taskRunId: 'task',
        newPage: mode === 'ordinary' ? true : 'webMCP',
      });
      const commit = f.commitAuthorized(grant.requestId);
      if (mode === 'deny' || mode === 'switched') {
        await expect(commit).rejects.toThrow(
          mode === 'deny' ? 'browser_page_webmcp_declined' : 'browser_page_grant_changed',
        );
        expect(f.created).toEqual([]);
        expect(confirmations).toBe(1);
        continue;
      }
      await commit;
      const { pageId, leaseId, navigation } = (await f.acquire(grant.requestId)) as {
        pageId: string;
        leaseId: string;
        navigation: number;
      };
      f.pages.get(pageId)!.url = 'https://example.test/destination';
      await f.host.request({ op: 'confirm', leaseId });
      const binding = { leaseId, expectedNavigation: navigation };
      expect(await f.host.request({ op: 'pageWebMcp', ...binding })).toMatchObject({
        value: { invocable: mode !== 'ordinary' },
      });
      const command = {
        op: 'pageManagement',
        ...binding,
        request: { action: 'webMcpInvoke', name: 'sample', input: {} },
      };
      const result = await f.host.request(command).catch((e: unknown) => e);
      if (mode === 'accepted') expect(result).toMatchObject({ value: { status: 'pending' } });
      else expect(serializeBrowserPageFailure(result, command)?.kind).toBe('not_dispatched');
      expect(dispatched).toBe(mode === 'accepted' ? 1 : 0);
      expect(confirmations).toBe(mode === 'ordinary' ? 0 : 1);
    } finally {
      f.dispose();
    }
  }
});

test('retained address inspection reads only the exact released tab before ordinary grant checks', async () => {
  const f = fixture();
  try {
    const original = f.add('original', scope, 'https://example.test/signin');
    const existingPage = retainedIdentity(f.host, 'original');
    const currentUrl = 'https://other.example.test/private';
    const decoy = f.add('decoy', scope, currentUrl);
    original.url = currentUrl;
    f.host.navigate('original');
    const request = { op: 'retainedPageState', ...scope, ...existingPage };
    for (const changes of [
      { storeId: 'foreign-store' },
      { sessionId: 'another-session' },
      { incarnation: createBrowserGrantRequestId() },
    ])
      await expect(f.host.request({ ...request, ...changes })).rejects.toThrow(
        'browser_page_existing_mismatch',
      );
    expect(await f.host.request(request)).toEqual({
      ...scope,
      ...existingPage,
      url: currentUrl,
      title: original.title,
    });
    expect(original.attached).toBe(0);
    expect(decoy.attached).toBe(0);
    expect(f.sent).toEqual([]);
    const grant = await f.prepare(createBrowserGrantRequestId(), 'new-run', {
      requireExisting: true,
      existingPage,
      url: currentUrl,
    });
    expect(grant.page.id).toBe('original');
    await expect(f.host.request(request)).rejects.toThrow('browser_page_existing_mismatch');
    original.url = 'https://other.example.test/moved-again';
    f.host.navigate('original');
    await expect(f.commitAuthorized(grant.requestId)).rejects.toThrow(
      'browser_page_existing_mismatch',
    );
    original.remove();
    f.pages.delete('original');
    await expect(f.host.request(request)).rejects.toThrow('browser_page_existing_missing');
    expect(decoy.attached).toBe(0);
    expect(f.created).toEqual([]);
    expect(f.sent).toEqual([]);
  } finally {
    f.dispose();
  }
});

test('retained identity fails before prepare after closure or same-id replacement without URL fallback', async () => {
  for (const replaced of [false, true]) {
    const f = fixture();
    try {
      const original = f.add('original', scope, 'https://example.test/destination');
      const existingPage = retainedIdentity(f.host, 'original');
      original.remove();
      f.pages.delete('original');
      if (replaced) f.add('original', scope, 'https://example.test/destination');
      const substitute = f.add('other', scope, 'https://example.test/destination');
      f.host.present('other', true);
      await expect(
        f.prepare(createBrowserGrantRequestId(), 'new-run', {
          requireExisting: true,
          existingPage,
        }),
      ).rejects.toThrow(replaced ? 'existing_mismatch' : 'existing_missing');
      expect(substitute.attached).toBe(0);
      expect([...f.pages.values()].every((row) => row.attached === 0)).toBe(true);
      expect(f.created).toEqual([]);
      expect(f.sent).toEqual([]);
    } finally {
      f.dispose();
    }
  }
});

test('existing-only attachment rechecks address and navigation before admitting the daemon', async () => {
  const f = fixture();
  try {
    const page = f.add('retained');
    const grant = await f.prepare(createBrowserGrantRequestId(), 'open', existingFields(f));
    await f.commitAuthorized(grant.requestId);
    page.onAttach = () => {
      page.url = 'https://example.test/changed-during-attach';
      f.host.navigate('retained');
    };
    const error = await f.acquire(grant.requestId).catch((error) => error);
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof Error ? error.message : undefined).toBe(
      'browser_page_existing_mismatch',
    );
    expect(serializeBrowserPageFailure(error, { op: 'acquire' })).toEqual({
      kind: 'effect_unknown',
      op: 'acquire',
    });
    expect(f.host.state('retained')?.phase).toBe('unknown');
    expect(f.sent).toEqual([]);
    expect(f.created).toEqual([]);
    expect(page.url).toBe('https://example.test/changed-during-attach');
  } finally {
    f.dispose();
  }
});

test('fresh open uses URL only to find a unique existing match and never selects a different visible page', async () => {
  for (const duplicate of [false, true]) {
    const f = fixture();
    try {
      const original = f.add('visible', scope, 'https://example.test/keep');
      f.host.present('visible', true);
      if (duplicate) {
        f.add('a', scope, 'https://example.test/destination');
        f.add('b', scope, 'https://example.test/destination');
        await expect(f.prepare()).rejects.toThrow('browser_page_existing_ambiguous');
        expect(f.created).toEqual([]);
      } else {
        const grant = await f.prepare();
        expect(grant.page.kind).toBe('new');
        await f.commitAuthorized(grant.requestId);
        expect((await f.acquire(grant.requestId)) as object).not.toMatchObject({
          pageId: 'visible',
        });
        expect(f.created).toHaveLength(1);
      }
      expect(original.url).toBe('https://example.test/keep');
      expect(original.attached).toBe(0);
      expect(f.sent).toEqual([]);
    } finally {
      f.dispose();
    }
  }
});

test('only a unique never-used initial blank can be initialized; historical or multiple blanks are left untouched', async () => {
  for (const mode of ['pristine', 'navigated', 'multiple'] as const) {
    const f = fixture();
    try {
      const blank = f.add('blank', scope, 'about:blank');
      if (mode === 'navigated') f.host.navigate('blank');
      if (mode === 'multiple') f.add('other-blank', scope, '');
      const grant = await f.prepare();
      expect(grant.page.kind).toBe(mode === 'pristine' ? 'existing' : 'new');
      if (mode === 'pristine') expect(grant.page.id).toBe('blank');
      await f.commitAuthorized(grant.requestId);
      expect(f.created).toHaveLength(mode === 'pristine' ? 0 : 1);
      expect(blank.url).toBe('about:blank');
      expect(blank.attached).toBe(0);
      expect(f.sent).toEqual([]);
    } finally {
      f.dispose();
    }
  }
});

test('a new-page grant can open beyond eight retained pages without binding or navigating an existing page', async () => {
  const f = fixture();
  try {
    for (let i = 0; i < 8; i++) f.add(`old-${i}`, scope, `https://example.test/keep-${i}`);
    f.host.present('old-0', true);
    const grant = await f.prepare();
    expect(grant).toMatchObject({ state: 'question', page: { kind: 'new' } });
    expect(f.created).toEqual([]);
    const committed = await f.commitAuthorized(grant.requestId);
    expect(committed.page.id).toBe(f.created[0]);
    expect(f.created).toHaveLength(1);
    expect(f.sent).toEqual([]);
    for (let i = 0; i < 8; i++)
      expect(f.pages.get(`old-${i}`)).toMatchObject({
        attached: 0,
        url: `https://example.test/keep-${i}`,
      });
  } finally {
    f.dispose();
  }
});

test('existing-only requests cannot omit or forge the private identity shape', async () => {
  const f = fixture();
  try {
    f.add('retained');
    for (const existingPage of [
      undefined,
      null,
      {},
      { pageId: 'retained' },
      { pageId: 'retained', incarnation: createBrowserGrantRequestId(), extra: true },
    ])
      await expect(
        f.prepare(createBrowserGrantRequestId(), 'open', { requireExisting: true, existingPage }),
      ).rejects.toThrow('page_request_invalid');
    expect(f.created).toEqual([]);
    expect(f.sent).toEqual([]);
  } finally {
    f.dispose();
  }
});

test('original Tool dispatch receipt pins one exact page and cannot be replaced or borrowed', async () => {
  const f = fixture();
  try {
    const page = f.add('a');
    f.host.present('a', true);
    const grant = await f.prepare();
    expect(page.attached).toBe(0);
    expect(f.host.state('a')?.phase).toBe('human');
    expect((await f.commitAuthorized(grant.requestId)).state).toBe('committed');
    expect(await f.commitAuthorized(grant.requestId)).toEqual(await f.inspect(grant.requestId));
    expect(f.host.state('a')?.phase).toBe('armed');
    await expect(f.commitAuthorized(grant.requestId, 'b'.repeat(64))).rejects.toThrow(
      'receipt_conflict',
    );
    await expect(
      f.host.request({
        op: 'commitGrant',
        requestId: grant.requestId,
        interactionId: 'question',
        decisionRevision: '1',
      }),
    ).rejects.toThrow('page_request_invalid');
    await expect(f.acquire()).rejects.toThrow('explicit_grant_required');
    await expect(f.acquire(grant.requestId, 'foreign-browser')).rejects.toThrow('grant');
    const lease = await f.acquire(grant.requestId);
    expect(lease).toMatchObject({ pageId: 'a' });
    expect(page.attached).toBe(1);
    expect((await f.inspect(grant.requestId)).consumed).toBe(true);
  } finally {
    f.dispose();
  }
});

test('dispatch receipt rejects foreign execution, malformed digest and mixed proof before arm or attach', async () => {
  const f = fixture();
  try {
    const page = f.add('a');
    f.host.present('a', true);
    const grant = await f.prepare();
    for (const fields of [
      { executionId: 'foreign-tool', authorizationDigest: 'a'.repeat(64) },
      { executionId: 'original-tool', authorizationDigest: 'not-a-digest' },
      { executionId: 'original-tool', authorizationDigest: 'A'.repeat(64) },
      { executionId: 'original-tool' },
      {
        executionId: 'original-tool',
        authorizationDigest: 'a'.repeat(64),
        interactionId: 'question',
        decisionRevision: '1',
      },
    ])
      await expect(
        f.host.request({ op: 'commitGrant', requestId: grant.requestId, ...fields }),
      ).rejects.toThrow('page_request_invalid');
    expect((await f.inspect(grant.requestId)).state).toBe('question');
    expect(f.host.state('a')?.phase).toBe('human');
    expect(page.attached).toBe(0);
    expect(f.created).toEqual([]);
    expect((await f.commitAuthorized(grant.requestId)).state).toBe('committed');
  } finally {
    f.dispose();
  }
});

test('original dispatch cannot revive changed navigation, selection, cancellation or a foreign request', async () => {
  for (const change of ['navigation', 'selection', 'cancel'] as const) {
    const f = fixture();
    try {
      const page = f.add('a');
      f.host.present('a', true);
      const grant = await f.prepare();
      if (change === 'navigation') f.host.navigate('a');
      if (change === 'selection') f.selected = { ...f.selected, viewSelection: 2 };
      if (change === 'cancel') await f.cancel(grant.requestId);
      const result = await f.commitAuthorized(grant.requestId);
      expect(result.state).toBe(change === 'cancel' ? 'cancelled' : 'expired');
      await expect(f.acquire(grant.requestId)).rejects.toThrow('grant');
      await expect(f.commitAuthorized(createBrowserGrantRequestId())).rejects.toThrow(
        'grant_unavailable',
      );
      expect(page.attached).toBe(0);
      expect(f.host.state('a')?.phase).toBe('human');
    } finally {
      f.dispose();
    }
  }
});

test('Question grant pins one exact page, commits one receipt once, and cannot be borrowed by a legacy or foreign intent', async () => {
  const f = fixture();
  try {
    const page = f.add('a');
    f.host.present('a', true);
    const grant = await f.prepare();
    expect(grant.state).toBe('question');
    expect(grant.page).toEqual({
      kind: 'existing',
      id: 'a',
      title: 'Page a',
      url: 'https://example.test/destination',
    });
    expect(page.attached).toBe(0);
    expect(f.host.state('a')?.phase).toBe('human');
    expect((await f.commitAuthorized(grant.requestId)).state).toBe('committed');
    expect(await f.commitAuthorized(grant.requestId)).toEqual(await f.inspect(grant.requestId));
    expect(f.host.state('a')?.phase).toBe('armed');
    await expect(f.commitAuthorized(grant.requestId, 'b'.repeat(64))).rejects.toThrow(
      'receipt_conflict',
    );
    await expect(f.acquire()).rejects.toThrow('explicit_grant_required');
    await expect(
      f.host.request({
        op: 'acquire',
        ...scope,
        executionId: 'browser-job',
        browserId: 'open',
        grantId: grant.requestId,
        grantExecutionId: 'foreign-tool',
      }),
    ).rejects.toThrow('grant_changed');
    await expect(f.acquire(grant.requestId, 'another-open')).rejects.toThrow('grant');
    const lease = await f.acquire(grant.requestId);
    expect(lease).toMatchObject({ pageId: 'a' });
    expect(page.attached).toBe(1);
    expect((await f.inspect(grant.requestId)).consumed).toBe(true);
    expect((await f.cancel(grant.requestId)).state).toBe('committed');
    expect(f.host.state('a')?.phase).toBe('acquiring');
    await expect(f.acquire(grant.requestId)).rejects.toThrow('grant_consumed');
  } finally {
    f.dispose();
  }
});

test('new-page approval allocates nothing before consent, survives lost commit acknowledgement, and cancels only its unused blank page', async () => {
  const f = fixture();
  try {
    const grant = await f.prepare();
    expect(grant.state).toBe('question');
    expect(grant.page.kind).toBe('new');
    expect(f.pages.size).toBe(0);
    await f.commitAuthorized(grant.requestId); // Deliberately discard this original response.
    const recovered = await f.inspect(grant.requestId);
    expect(recovered.state).toBe('committed');
    expect(f.created).toHaveLength(1);
    expect(recovered.page.id).toBe(f.created[0]);
    expect(f.pages.get(recovered.page.id!)?.url).toBe('');
    await f.commitAuthorized(grant.requestId);
    expect(f.created).toHaveLength(1);
    expect((await f.cancel(grant.requestId)).state).toBe('cancelled');
    expect(f.pages.size).toBe(0);
    expect(f.closed).toEqual(f.created);
    await f.cancel(grant.requestId);
    expect(f.closed).toHaveLength(1);
  } finally {
    f.dispose();
  }
});

test('existing manual grant is a zero-Question pinned fast path even in the background', async () => {
  const f = fixture();
  try {
    f.add('a');
    f.host.arm('a', scope);
    f.selected = { ...f.selected, sessionId: 'background-b', viewSelection: 2 };
    const grant = await f.prepare();
    expect(grant.state).toBe('ready');
    expect(grant.page.id).toBe('a');
    await expect(f.acquire()).rejects.toThrow('explicit_grant_required');
    expect(await f.acquire(grant.requestId)).toMatchObject({ pageId: 'a' });
    expect(f.pages.get('a')?.attached).toBe(1);
  } finally {
    f.dispose();
  }
});

test('rejection/cancellation creates no page and repeated preparation cannot change an original intent', async () => {
  const f = fixture();
  try {
    const grant = await f.prepare();
    expect(await f.prepare(grant.requestId)).toEqual(grant);
    await expect(f.prepare(grant.requestId, 'different')).rejects.toThrow('intent_conflict');
    await expect(f.prepare()).rejects.toThrow('grant_pending');
    expect((await f.cancel(grant.requestId)).state).toBe('cancelled');
    expect((await f.commitAuthorized(grant.requestId)).state).toBe('cancelled');
    expect(f.created).toHaveLength(0);
    await expect(f.acquire(grant.requestId)).rejects.toThrow('grant');
  } finally {
    f.dispose();
  }
});

for (const change of ['selection', 'navigation'] as const)
  test(`a ${change} change expires the original Question without granting its replacement`, async () => {
    const f = fixture();
    try {
      f.add('a');
      const grant = await f.prepare();
      if (change === 'selection')
        f.selected = { ...f.selected, viewSelection: 3 }; // A-B-A
      else f.host.navigate('a');
      expect((await f.commitAuthorized(grant.requestId)).state).toBe('expired');
      expect(f.host.state('a')?.phase).toBe('human');
      await expect(f.acquire(grant.requestId)).rejects.toThrow('grant');
    } finally {
      f.dispose();
    }
  });

test('withdrawal and a later manual grant cannot be adopted or undone by an older proposal', async () => {
  const f = fixture();
  try {
    f.add('a');
    f.add('b', scope, 'https://example.test/other');
    f.host.present('a', true);
    const grant = await f.prepare();
    await f.commitAuthorized(grant.requestId);
    f.host.arm('a', scope); // Withdraw the proposal's armed grant.
    expect(f.host.state('a')?.phase).toBe('human');
    f.host.arm('b', scope);
    await expect(f.acquire(grant.requestId)).rejects.toThrow('grant');
    await f.cancel(grant.requestId);
    expect(f.host.state('b')?.phase).toBe('armed');
    expect(await f.acquire()).toMatchObject({ pageId: 'b' });
  } finally {
    f.dispose();
  }
});

test('expiry reclaims only the untouched unconsumed page; navigation and a newer manual grant preserve human work', async () => {
  const f = fixture();
  try {
    const first = await f.prepare();
    const committed = await f.commitAuthorized(first.requestId);
    setSystemTime(new Date(committed.expiresAt + 1));
    expect((await f.inspect(first.requestId)).state).toBe('expired');
    expect(f.pages.size).toBe(0);
    const next = await f.prepare();
    const second = await f.commitAuthorized(next.requestId);
    const id = second.page.id!;
    f.host.arm(id, scope);
    f.host.arm(id, scope); // A new explicit manual authorization.
    await f.cancel(next.requestId);
    expect(f.pages.has(id)).toBe(true);
    expect(f.host.state(id)?.phase).toBe('armed');
  } finally {
    setSystemTime();
    f.dispose();
  }
});

test('ambiguous matching pages fail, and pending new proposals do not block manual tabs', async () => {
  const f = fixture();
  try {
    f.add('a');
    f.add('b');
    await expect(f.prepare()).rejects.toThrow('browser_page_existing_ambiguous');
    expect(f.created).toHaveLength(0);
  } finally {
    f.dispose();
  }
  const full = fixture();
  try {
    for (let i = 0; i < 7; i++) full.add(`other-${i}`, { ...scope, sessionId: 'other' });
    const grant = await full.prepare();
    full.add('manual-eighth');
    expect(full.pages.size).toBe(8);
    expect(full.created).toEqual([]);
    await full.commitAuthorized(grant.requestId);
    expect(full.pages.size).toBe(9);
  } finally {
    full.dispose();
  }
});

test('a new manual grant during a Question expires it rather than creating two armed pages', async () => {
  const f = fixture();
  try {
    f.add('a');
    f.add('b', scope, 'https://example.test/other');
    f.host.present('a', true);
    const grant = await f.prepare();
    f.host.arm('b', scope);
    expect((await f.commitAuthorized(grant.requestId)).state).toBe('expired');
    expect(f.host.state('a')?.phase).toBe('human');
    expect(f.host.state('b')?.phase).toBe('armed');
  } finally {
    f.dispose();
  }
});

test('prepared manual fast path and committed Question both reject later selection or navigation changes', async () => {
  for (const mode of ['ready-selection', 'committed-selection', 'committed-navigation'] as const) {
    const f = fixture();
    try {
      f.add('a');
      if (mode === 'ready-selection') f.host.arm('a', scope);
      const grant = await f.prepare();
      if (mode !== 'ready-selection') await f.commitAuthorized(grant.requestId);
      if (mode === 'committed-navigation') f.host.navigate('a');
      else f.selected = { ...f.selected, viewSelection: 3 };
      await expect(f.acquire(grant.requestId)).rejects.toThrow('grant_changed');
      expect(f.pages.get('a')?.attached).toBe(0);
      expect(f.host.state('a')?.phase).toBe(mode === 'ready-selection' ? 'armed' : 'human');
    } finally {
      f.dispose();
    }
  }
});

test('cancellation disarms an unused proposal but does not close a newly created page that the human navigated', async () => {
  const f = fixture();
  try {
    const grant = await f.prepare();
    const committed = await f.commitAuthorized(grant.requestId);
    const id = committed.page.id!;
    f.host.navigate(id);
    f.pages.get(id)!.url = 'https://example.test/human-work';
    await f.cancel(grant.requestId);
    expect(f.pages.has(id)).toBe(true);
    expect(f.host.state(id)?.phase).toBe('human');
    expect(f.closed).toHaveLength(0);
  } finally {
    f.dispose();
  }
});

test('cancelled or new proposals never wash an actual lease unknown into manual authority', async () => {
  const f = fixture();
  try {
    f.add('a');
    const grant = await f.prepare();
    await f.commitAuthorized(grant.requestId);
    await f.acquire(grant.requestId);
    f.host.fail('a');
    await f.cancel(grant.requestId);
    expect(f.host.state('a')?.phase).toBe('unknown');
    await expect(f.prepare(createBrowserGrantRequestId(), 'next')).rejects.toThrow('already_bound');
    expect(() => f.host.arm('a', scope)).toThrow('grant_denied');
    expect(f.host.state('a')?.phase).toBe('unknown');
  } finally {
    f.dispose();
  }
});

test('requireExisting pins a matching live page, echoes the intent and recovers the original commit without allocation or navigation', async () => {
  for (const mode of ['question', 'manual'] as const) {
    const f = fixture();
    try {
      const page = f.add('retained', scope, 'https://EXAMPLE.test:443/destination');
      if (mode === 'manual') f.host.arm('retained', scope);
      const requestId = createBrowserGrantRequestId(),
        first = await f.prepare(requestId, 'open', existingFields(f));
      expect(first).toMatchObject({
        requireExisting: true,
        state: mode === 'manual' ? 'ready' : 'question',
        page: { kind: 'existing', id: 'retained', url: page.url },
      });
      expect(await f.prepare(requestId, 'open', existingFields(f))).toEqual(first);
      // The first reply can be lost; inspect and exact receipt reentry keep the same page.
      const committed = await f.commitAuthorized(requestId);
      expect(committed).toMatchObject({ requireExisting: true, page: { id: 'retained' } });
      expect(await f.inspect(requestId)).toEqual(committed);
      expect(await f.commitAuthorized(requestId)).toEqual(committed);
      expect(f.created).toEqual([]);
      expect(f.closed).toEqual([]);
      expect(page.attached).toBe(0);
      expect(f.sent).toEqual([]);
      expect(await f.acquire(requestId)).toMatchObject({ pageId: 'retained' });
      expect(page.attached).toBe(1);
      expect(f.sent).toEqual([]);
    } finally {
      f.dispose();
    }
  }
});

test('requireExisting missing, foreign and ambiguous pages reject before allocation or CDP', async () => {
  for (const mode of ['missing', 'foreign-store', 'foreign-session', 'ambiguous'] as const) {
    const f = fixture();
    try {
      if (mode === 'foreign-store')
        f.add('foreign', { ...scope, storeId: 'other-store' }, 'https://example.test/destination');
      if (mode === 'foreign-session')
        f.add(
          'foreign',
          { ...scope, sessionId: 'other-session' },
          'https://example.test/destination',
        );
      if (mode === 'ambiguous') {
        f.add('a', scope, 'https://example.test/destination');
        f.add('b', scope, 'https://example.test/destination');
      }
      const requestId = createBrowserGrantRequestId();
      const error = await f.prepare(requestId, 'open', existingFields(f)).catch((e) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe('browser_page_existing_missing');
      expect(serializeBrowserPageFailure(error, { op: 'prepareGrant' })).toEqual({
        kind: 'not_dispatched',
        op: 'prepareGrant',
      });
      await expect(f.inspect(requestId)).rejects.toThrow('grant_unavailable');
      expect(f.created).toEqual([]);
      expect(f.closed).toEqual([]);
      expect(f.sent).toEqual([]);
      expect([...f.pages.values()].every((page) => page.attached === 0)).toBe(true);
    } finally {
      f.dispose();
    }
  }
});

test('requireExisting mismatched or blank URLs never navigate an existing page to satisfy the request', async () => {
  for (const url of [
    '',
    'https://example.test/changed',
    'https://example.test/destination#other',
    'file:///private/tmp/page',
  ]) {
    const f = fixture();
    try {
      const page = f.add('retained', scope, url);
      await expect(
        f.prepare(createBrowserGrantRequestId(), 'open', existingFields(f)),
      ).rejects.toThrow('browser_page_existing_mismatch');
      expect(page.url).toBe(url);
      expect(f.host.state('retained')?.phase).toBe('human');
      expect(page.attached).toBe(0);
      expect(f.created).toEqual([]);
      expect(f.sent).toEqual([]);
    } finally {
      f.dispose();
    }
  }
});

test('requireExisting is strict and bound to the first request; prepare, inspect and commit cannot flip or inject it', async () => {
  for (const required of [false, true]) {
    const f = fixture();
    try {
      f.add('retained', scope, 'https://example.test/destination');
      const requestId = createBrowserGrantRequestId(),
        fields = required ? existingFields(f) : {},
        first = await f.prepare(requestId, 'open', fields);
      await expect(f.prepare(requestId, 'open', required ? {} : existingFields(f))).rejects.toThrow(
        'intent_conflict',
      );
      for (const requireExisting of [false, null, 0, 'true'])
        await expect(
          f.prepare(createBrowserGrantRequestId(), 'open', { requireExisting }),
        ).rejects.toThrow('page_request_invalid');
      for (const op of ['inspectGrant', 'commitGrant'])
        await expect(f.host.request({ op, requestId, requireExisting: true })).rejects.toThrow(
          'page_request_invalid',
        );
      expect(await f.inspect(requestId)).toEqual(first);
      expect((await f.commitAuthorized(requestId)).requireExisting).toBe(
        required ? true : undefined,
      );
      await expect(f.commitAuthorized(requestId, 'b'.repeat(64))).rejects.toThrow(
        'receipt_conflict',
      );
      expect(f.created).toEqual([]);
      expect(f.sent).toEqual([]);
    } finally {
      f.dispose();
    }
  }
});

test('requireExisting rechecks the original live incarnation, navigation and URL before commit and acquire', async () => {
  for (const stage of ['prepared', 'committed'] as const)
    for (const change of ['url', 'navigation', 'closed', 'replaced'] as const) {
      const f = fixture();
      try {
        const page = f.add('retained', scope, 'https://example.test/destination'),
          requestId = createBrowserGrantRequestId(),
          fields = existingFields(f);
        await f.prepare(requestId, 'open', fields);
        if (stage === 'committed') await f.commitAuthorized(requestId);
        if (change === 'url') page.url = 'https://example.test/human-change';
        if (change === 'navigation') f.host.navigate('retained');
        if (change === 'closed' || change === 'replaced') {
          page.remove();
          f.pages.delete('retained');
          if (change === 'replaced') f.add('retained', scope, 'https://example.test/destination');
        }
        const op = stage === 'prepared' ? 'commitGrant' : 'acquire',
          error = await (stage === 'prepared'
            ? f.commitAuthorized(requestId)
            : f.acquire(requestId)
          ).catch((e) => e);
        expect(error).toBeInstanceOf(Error);
        expect(error instanceof Error ? error.message : undefined).toBe(
          change === 'closed' ? 'browser_page_existing_missing' : 'browser_page_existing_mismatch',
        );
        expect(serializeBrowserPageFailure(error, { op })).toEqual({ kind: 'not_dispatched', op });
        expect(await f.inspect(requestId)).toMatchObject({
          state: 'expired',
          requireExisting: true,
          consumed: false,
        });
        expect(f.created).toEqual([]);
        expect(f.closed).toEqual([]);
        expect(f.sent).toEqual([]);
        expect([...f.pages.values()].every((row) => row.attached === 0)).toBe(true);
        // Reentry cannot retarget even a replacement with the same id and URL.
        await expect(f.prepare(requestId, 'open', fields)).rejects.toThrow(
          change === 'closed' ? 'existing_missing' : 'existing_mismatch',
        );
      } finally {
        f.dispose();
      }
    }
});

test('exact retained identity survives foreground selection changes while cancellation still denies acquisition', async () => {
  for (const change of ['selection', 'cancel'] as const) {
    const f = fixture();
    try {
      const page = f.add('retained', scope, 'https://example.test/destination'),
        grant = await f.prepare(createBrowserGrantRequestId(), 'open', existingFields(f));
      if (change === 'selection') f.selected = { ...f.selected, viewSelection: 2 };
      else await f.cancel(grant.requestId);
      expect(await f.commitAuthorized(grant.requestId)).toMatchObject({
        state: change === 'cancel' ? 'cancelled' : 'committed',
        requireExisting: true,
      });
      if (change === 'cancel') {
        await expect(f.acquire(grant.requestId)).rejects.toThrow('grant_changed');
        expect(page.attached).toBe(0);
        expect(f.host.state('retained')?.phase).toBe('human');
      } else {
        expect(await f.acquire(grant.requestId)).toMatchObject({ pageId: 'retained' });
        expect(page.attached).toBe(1);
      }
      expect(f.created).toEqual([]);
      expect(f.sent).toEqual([]);
    } finally {
      f.dispose();
    }
  }
});

for (const terminal of ['cancelled', 'expired', 'consumed'] as const)
  test(`128 ${terminal} grants reclaim capacity after their fixed retry window without replay`, async () => {
    const f = fixture();
    const start = Date.now();
    setSystemTime(new Date(start));
    try {
      const ids: string[] = [];
      for (let index = 0; index < 128; index++) {
        if (terminal === 'consumed') {
          f.add('page');
          f.host.arm('page', scope);
        }
        const grant = await f.prepare();
        ids.push(grant.requestId);
        if (terminal === 'consumed') {
          await f.acquire(grant.requestId);
          f.pages.get('page')!.remove();
          f.pages.delete('page');
        } else if (terminal === 'cancelled') await f.cancel(grant.requestId);
        else {
          f.selected = { ...f.selected, viewSelection: f.selected.viewSelection + 1 };
          expect((await f.inspect(grant.requestId)).state).toBe('expired');
        }
      }
      const original = await f.inspect(ids[0]!);
      expect(await f.prepare(ids[0]!)).toEqual(original);
      await expect(f.prepare(ids[0]!, 'changed')).rejects.toThrow('intent_conflict');
      await expect(f.prepare()).rejects.toThrow('grant_capacity');
      setSystemTime(new Date(start + 10 * 60 * 1000));
      const next = await f.prepare();
      expect(next.state).toBe('question');
      await expect(f.inspect(ids[0]!)).rejects.toThrow('grant_unavailable');
      await expect(f.prepare(ids[0]!)).rejects.toThrow('grant_expired');
      await expect(f.prepare(ids[0]!, 'changed')).rejects.toThrow('grant_expired');
      await expect(f.commitAuthorized(ids[0]!)).rejects.toThrow('grant_unavailable');
      // A backwards wall-clock jump must not reopen a reclaimed request's lifetime.
      setSystemTime(new Date(start));
      await expect(f.prepare(ids[0]!)).rejects.toThrow('grant_expired');
      expect(f.created).toHaveLength(0);
    } finally {
      setSystemTime();
      f.dispose();
    }
  });

test('new grants reject legacy IDs and future timestamps before allocating or reserving', async () => {
  const f = fixture();
  const now = Date.now();
  setSystemTime(new Date(now));
  try {
    const current = createBrowserGrantRequestId();
    // Change the UUID version nibble, preserving all 48 timestamp bits even
    // when a timestamp group itself begins with 7.
    const legacy = `${current.slice(0, 14)}4${current.slice(15)}`;
    expect(current[14]).toBe('7');
    expect(legacy.slice(0, 14)).toBe(current.slice(0, 14));
    await expect(f.prepare(legacy)).rejects.toThrow('page_request_invalid');
    setSystemTime(new Date(now + 1));
    const future = createBrowserGrantRequestId();
    setSystemTime(new Date(now));
    await expect(f.prepare(future)).rejects.toThrow('page_request_invalid');
    expect((await f.prepare()).state).toBe('question');
    expect(f.created).toHaveLength(0);
  } finally {
    setSystemTime();
    f.dispose();
  }
});

test('a task label is bound by the original Service proposal, appears on attachment, and survives release without authority', async () => {
  const f = fixture();
  try {
    f.add('original');
    for (const taskRunId of ['', null, 20, 'x'.repeat(129)]) {
      await expect(f.prepare(createBrowserGrantRequestId(), 'open', { taskRunId })).rejects.toThrow(
        'page_request_invalid',
      );
    }
    const token = createBrowserGrantRequestId();
    const grant = await f.prepare(token, 'open', { taskRunId: 'run' });
    await expect(f.prepare(token, 'open', { taskRunId: 'other' })).rejects.toThrow(
      'grant_intent_conflict',
    );
    expect(f.host.state('original')?.task).toBeUndefined();
    await f.commitAuthorized(grant.requestId);
    expect(f.host.state('original')?.task).toBeUndefined();
    const { leaseId } = (await f.acquire(grant.requestId)) as { leaseId: string };
    expect(f.host.state('original')?.task).toEqual({ runId: 'run', sequence: 1 });
    await f.host.request({ op: 'confirm', leaseId });
    await f.host.request({ op: 'revoke', leaseId });
    await f.host.request({ op: 'release', leaseId, channelRevoked: true });
    expect(f.host.state('original')).toMatchObject({
      phase: 'human',
      task: { runId: 'run', sequence: 1 },
    });
    expect(f.host.state('original')?.browserId).toBeUndefined();
    await expect(
      f.host.request({ op: 'cdp', leaseId, method: 'Page.getFrameTree', params: {} }),
    ).rejects.toThrow();
    f.pages.get('original')!.remove();
    f.add('original');
    expect(f.host.state('original')?.task).toBeUndefined();
  } finally {
    f.dispose();
  }
});

test('URL-only grants cannot reclaim previously acquired human pages after manual navigation', async () => {
  const f = fixture();
  try {
    const page = f.add('retained');
    const first = await f.prepare();
    await f.commitAuthorized(first.requestId);
    const { leaseId } = (await f.acquire(first.requestId)) as { leaseId: string };
    await f.host.request({ op: 'confirm', leaseId });
    await f.host.request({ op: 'revoke', leaseId });
    await f.host.request({ op: 'release', leaseId, channelRevoked: true });
    const identity = retainedIdentity(f.host, 'retained');
    const previousUrl = page.url;
    page.url = 'https://other.test/user-finished';
    f.host.navigate('retained');
    expect(f.host.state('retained')?.phase).toBe('human');
    await expect(
      f.prepare(createBrowserGrantRequestId(), 'implicit', { url: page.url }),
    ).rejects.toThrow('browser_page_existing_mismatch');
    expect(f.host.state('retained')?.phase).toBe('human');
    expect(page.attached).toBe(1);
    expect(f.created).toEqual([]);
    expect(f.sent).toEqual([]);

    // Stale original address cannot rebind this exact page. An authorized
    // fresh observation can bind the actual current URL and incarnation.
    await expect(
      f.prepare(createBrowserGrantRequestId(), 'stale', {
        url: previousUrl,
        requireExisting: true,
        existingPage: identity,
      }),
    ).rejects.toThrow('browser_page_existing_mismatch');
    const fresh = await f.prepare(createBrowserGrantRequestId(), 'explicit', {
      url: page.url,
      requireExisting: true,
      existingPage: identity,
    });
    await f.commitAuthorized(fresh.requestId);
    const next = (await f.acquire(fresh.requestId, 'explicit')) as { leaseId: string };
    expect(next).toMatchObject(identity);
    expect(page.attached).toBe(2);
    expect(f.created).toEqual([]);
    expect(f.sent).toEqual([]);

    // A direct native manual arm is an independent explicit user action.
    await f.host.request({ op: 'confirm', leaseId: next.leaseId });
    await f.host.request({ op: 'revoke', leaseId: next.leaseId });
    await f.host.request({ op: 'release', leaseId: next.leaseId, channelRevoked: true });
    f.host.arm('retained', scope);
    const manual = await f.prepare(createBrowserGrantRequestId(), 'manual', { url: page.url });
    expect(manual).toMatchObject({ state: 'ready', page: { id: 'retained' } });
    await f.commitAuthorized(manual.requestId);
    expect(await f.acquire(manual.requestId, 'manual')).toMatchObject(identity);
    expect(page.attached).toBe(3);
  } finally {
    f.dispose();
  }
});

test('verified parent selection creates an isolated child page and clears its pending grants', async () => {
  const f = fixture();
  try {
    f.add('parent');
    const child = { sessionId: 'child', taskRunId: 'run' };
    const bound = { ...child, verifiedRootSessionId: scope.sessionId };
    await expect(f.prepare(undefined, 'open', child)).rejects.toThrow('browser_page_scope_denied');
    await expect(
      f.prepare(undefined, 'open', { ...child, verifiedRootSessionId: 'sibling' }),
    ).rejects.toThrow('browser_page_scope_denied');
    const switching = await f.prepare(undefined, 'open', bound);
    f.selected = { ...f.selected, sessionId: 'unrelated', viewSelection: 2 };
    expect((await f.inspect(switching.requestId)).state).toBe('expired');
    expect(f.created).toHaveLength(0);
    f.selected = { ...f.selected, ...scope, viewSelection: 3 };
    const first = await f.prepare(undefined, 'open', bound);
    expect(first.page.kind).toBe('new');
    await expect(f.prepare(first.requestId, 'open', child)).rejects.toThrow(
      'browser_page_grant_intent_conflict',
    );
    await f.host.request({ op: 'clearSiteGrants', ...scope });
    expect((await f.inspect(first.requestId)).state).toBe('cancelled');
    const second = await f.prepare(undefined, 'open', bound);
    await f.commitAuthorized(second.requestId);
    expect(f.host.state(f.created[0]!)?.sessionId).toBe('child');
    expect(f.pages.get('parent')?.attached).toBe(0);
    await expect(f.acquire(second.requestId)).rejects.toThrow('grant');
    await f.host.request({
      op: 'acquire',
      storeId: scope.storeId,
      sessionId: child.sessionId,
      executionId: 'browser-job',
      browserId: 'open',
      grantId: second.requestId,
      grantExecutionId: 'original-tool',
    });
    const id = f.created[0]!;
    expect(f.host.allowsNavigation(id, 'https://example.test/new')).toBe(true);
    expect(f.host.allowsNavigation(id, 'https://other.test/new')).toBe(true);
    await f.host.request({ op: 'clearSiteGrants', ...scope });
    expect(f.host.allowsNavigation(id, 'https://example.test/new')).toBe(false);
  } finally {
    f.dispose();
  }
});

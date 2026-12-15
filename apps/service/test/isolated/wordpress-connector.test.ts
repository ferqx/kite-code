import { expect, it, mock } from 'bun:test';
import { Buffer } from 'node:buffer';
import {
  createWordPressConnector,
  type WordPressDraftApproval,
  wordPressDraftApprovalDigest,
} from '../../src/wordpress-connector';

const sample = {
  site: 'https://wordpress.example/site',
  username: 'contributor',
  applicationPassword: 'aaaa bbbb cccc dddd eeee ffff',
};
const next = { ...sample, applicationPassword: '1111 2222 3333 4444 5555 6666' };
const draft = { title: 'Draft', content: 'First article' };

function fixture() {
  const saved = new Map<string, string>();
  let userId = 7;
  let canPublish = false;
  let postStatus = 201;
  let credentialFailed = false;
  const approvals = new Map<string, WordPressDraftApproval>();
  const consumeApproval = mock(async (proof: WordPressDraftApproval) => {
    const expected = approvals.get(proof.approvalId);
    if (JSON.stringify(expected) !== JSON.stringify(proof)) return false;
    approvals.delete(proof.approvalId);
    return true;
  });
  const fetchPublic = mock(async (_binding: string, target: URL, init: RequestInit) => {
    if (credentialFailed)
      return Response.json({ private: 'private-upstream-error' }, { status: 401 });
    if (target.pathname.endsWith('/introspect'))
      return Response.json({ uuid: '6eacc983-48c5-4087-93ee-683912af7e23' });
    if (target.pathname.endsWith('/users/me'))
      return Response.json({
        id: userId,
        capabilities: { edit_posts: true, publish_posts: canPublish },
      });
    if (target.pathname.endsWith('/posts') && init.method === 'POST') {
      if (postStatus === 307) return Response.redirect('https://evil.example/steal', 307);
      return Response.json({ id: 17, status: 'draft' }, { status: postStatus });
    }
    throw new Error('unexpected request');
  });
  const options = {
    profileId: 'profile-one',
    storeId: 'store-one',
    installationId: 'wordpress-one',
    fetchPublic,
    consumeApproval,
    vault: {
      async readOwned(scope: { ownerDigest: string }) {
        return saved.get(scope.ownerDigest) ?? null;
      },
      async writeOwned(scope: { ownerDigest: string }, value: string) {
        saved.set(scope.ownerDigest, value);
      },
      async removeOwned(scope: { ownerDigest: string }) {
        saved.delete(scope.ownerDigest);
      },
    },
  };
  const plugin = createWordPressConnector(options);
  function approve(id: string, site: string, revision: string) {
    approvals.set(id, {
      operation: 'wordpress.create_draft',
      approvalId: id,
      profileId: options.profileId,
      storeId: options.storeId,
      installationId: options.installationId,
      revision,
      site,
      payloadDigest: wordPressDraftApprovalDigest(draft),
    });
  }
  return {
    options,
    saved,
    plugin,
    fetchPublic,
    consumeApproval,
    approve,
    configure(input: {
      userId?: number;
      canPublish?: boolean;
      credentialFailed?: boolean;
      postStatus?: number;
    }) {
      if (input.userId !== undefined) userId = input.userId;
      if (input.canPublish !== undefined) canPublish = input.canPublish;
      if (input.postStatus !== undefined) postStatus = input.postStatus;
      if (input.credentialFailed !== undefined) credentialFailed = input.credentialFailed;
    },
  };
}

it('installs only after read-only verification, keeps password in scoped vault and never exposes it in status', async () => {
  const { options, plugin, saved, fetchPublic } = fixture();
  expect(await plugin.status()).toEqual({
    state: 'not_connected',
    installationId: 'wordpress-one',
    revision: null,
  });
  const installed = await plugin.connect(sample);
  expect(installed).toMatchObject({
    state: 'connected',
    site: 'https://wordpress.example/site/',
    username: 'contributor',
    userId: 7,
  });
  expect(installed).not.toHaveProperty('applicationPassword');
  expect(
    fetchPublic.mock.calls.map(([binding, target, init]) => [
      binding,
      target.pathname,
      init.method,
    ]),
  ).toEqual([
    [
      'https://wordpress.example/site/',
      '/site/wp-json/wp/v2/users/me/application-passwords/introspect',
      'GET',
    ],
    ['https://wordpress.example/site/', '/site/wp-json/wp/v2/users/me', 'GET'],
  ]);
  expect(saved.size).toBe(1);
  expect(await createWordPressConnector(options).status()).toEqual(installed);
  expect(
    (await createWordPressConnector({ ...options, storeId: 'different-store' }).status()).state,
  ).toBe('not_connected');
  expect(
    (await createWordPressConnector({ ...options, profileId: 'different-profile' }).status()).state,
  ).toBe('not_connected');
  expect(
    (await createWordPressConnector({ ...options, installationId: 'different-install' }).status())
      .state,
  ).toBe('not_connected');
});

it.each([
  'https://127.0.0.1',
  'https://[::1]',
  'https://foo.local',
  'https://wordpress.example:446',
  'https://localhost',
])('rejects inadmissible sites before contacting anything: %s', async (site) => {
  const { plugin, fetchPublic, saved } = fixture();
  await expect(plugin.connect({ ...sample, site })).rejects.toThrow(
    'wordpress_site_must_be_public_https',
  );
  expect(fetchPublic).not.toHaveBeenCalled();
  expect(saved.size).toBe(0);
});

it('retains the established binding on failed reconnect; explicit rebind replaces it only after verification', async () => {
  const { plugin, configure, fetchPublic } = fixture();
  const installed = await plugin.connect(sample);
  configure({ credentialFailed: true });
  await expect(plugin.reconnect(installed.revision!, next)).rejects.toThrow(
    'wordpress_auth_failed',
  );
  expect(await plugin.status()).toEqual(installed);
  configure({ credentialFailed: false });
  fetchPublic.mockClear();
  await expect(
    plugin.reconnect(installed.revision!, { ...next, site: 'https://other.example/' }),
  ).rejects.toThrow('wordpress_rebind_required');
  expect(fetchPublic).not.toHaveBeenCalled();
  const rebound = await plugin.rebind(installed.revision!, {
    ...next,
    site: 'https://other.example/',
  });
  expect(rebound).toMatchObject({
    state: 'connected',
    installationId: installed.installationId,
    site: 'https://other.example/',
  });
  expect(rebound.revision).not.toBe(installed.revision);
  await expect(plugin.disconnect(installed.revision!)).rejects.toThrow(
    'wordpress_installation_changed',
  );
  expect((await plugin.disconnect(rebound.revision!)).state).toBe('not_connected');
  expect((await plugin.status()).state).toBe('not_connected');
});

it('checks draft-content and installation-bound approval before any network and consumes it only once', async () => {
  const { plugin, approve, fetchPublic } = fixture();
  const installed = await plugin.connect(sample);
  if (installed.state !== 'connected') throw new Error('fixture failed');
  fetchPublic.mockClear();
  approve('approved-once', installed.site, installed.revision);
  const dispatch = { expectedRevision: installed.revision, approvalId: 'approved-once', draft };
  await expect(
    plugin.dispatchApprovedDraft({ ...dispatch, draft: { ...draft, content: 'Different' } }),
  ).rejects.toThrow('wordpress_draft_approval_required');
  expect(fetchPublic).not.toHaveBeenCalled();
  expect(await plugin.dispatchApprovedDraft(dispatch)).toEqual({ id: 17, status: 'draft' });
  const post = fetchPublic.mock.calls.filter(([, , init]) => init.method === 'POST');
  expect(post).toHaveLength(1);
  expect(JSON.parse(String(post[0]?.[2].body))).toEqual({ ...draft, status: 'draft' });
  expect(post[0]?.[2]).toMatchObject({
    redirect: 'manual',
    credentials: 'omit',
    headers: {
      authorization: `Basic ${Buffer.from('contributor:aaaabbbbccccddddeeeeffff').toString('base64')}`,
    },
  });
  await expect(plugin.dispatchApprovedDraft(dispatch)).rejects.toThrow(
    'wordpress_draft_approval_required',
  );
  expect(fetchPublic.mock.calls.filter(([, , init]) => init.method === 'POST')).toHaveLength(1);
});

it('blocks draft writes after privilege escalation or a site-side account ID rebind', async () => {
  const { plugin, approve, configure, fetchPublic } = fixture();
  const installed = await plugin.connect(sample);
  if (installed.state !== 'connected') throw new Error('fixture failed');
  approve('approval', installed.site, installed.revision);
  configure({ canPublish: true });
  await expect(
    plugin.dispatchApprovedDraft({
      expectedRevision: installed.revision,
      approvalId: 'approval',
      draft,
    }),
  ).rejects.toThrow('wordpress_auth_failed');
  expect(fetchPublic.mock.calls.filter(([, , init]) => init.method === 'POST')).toHaveLength(0);
  approve('new-approval', installed.site, installed.revision);
  configure({ canPublish: false, userId: 8 });
  await expect(
    plugin.dispatchApprovedDraft({
      expectedRevision: installed.revision,
      approvalId: 'new-approval',
      draft,
    }),
  ).rejects.toThrow('wordpress_rebind_required');
  expect(fetchPublic.mock.calls.filter(([, , init]) => init.method === 'POST')).toHaveLength(0);
});

it('does not reuse approval or retry when an attempted draft receives a redirect', async () => {
  const { plugin, approve, configure, fetchPublic } = fixture();
  const installed = await plugin.connect(sample);
  if (installed.state !== 'connected') throw new Error('fixture failed');
  approve('approval', installed.site, installed.revision);
  configure({ postStatus: 307 });
  const dispatch = { expectedRevision: installed.revision, approvalId: 'approval', draft };
  await expect(plugin.dispatchApprovedDraft(dispatch)).rejects.toThrow(
    'wordpress_draft_outcome_unknown',
  );
  await expect(plugin.dispatchApprovedDraft(dispatch)).rejects.toThrow(
    'wordpress_draft_approval_required',
  );
  expect(fetchPublic.mock.calls.filter(([, , init]) => init.method === 'POST')).toHaveLength(1);
  expect(
    fetchPublic.mock.calls.every(([, url]) => url.origin === 'https://wordpress.example'),
  ).toBe(true);
});

it('does not mark an unverified account installed or write it to the vault', async () => {
  const { plugin, configure, saved } = fixture();
  configure({ credentialFailed: true });
  await expect(plugin.connect(sample)).rejects.toThrow('wordpress_auth_failed');
  expect((await plugin.status()).state).toBe('not_connected');
  expect(saved.size).toBe(0);
});

it('serializes one owned installation across reconstructed service ports', async () => {
  const { plugin, options } = fixture();
  const otherPort = createWordPressConnector(options);
  const inFlight = plugin.connect(sample);
  await expect(otherPort.connect(next)).rejects.toThrow('wordpress_installation_busy');
  expect((await inFlight).state).toBe('connected');
});

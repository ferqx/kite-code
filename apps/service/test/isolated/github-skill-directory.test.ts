import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { acquireGithubPlugin, acquireGithubSkillDirectory } from '../../src/agent-plugin-github';

const revision = 'a'.repeat(40);
const api = 'https://api.github.com/repos/kite-test/fixtures';
type Entry = {
  path: string;
  type: 'blob' | 'tree' | 'commit';
  mode: string;
  sha: string;
  size?: number;
};
function hash(kind: string, value: Buffer) {
  return createHash('sha1').update(`${kind} ${value.length}\0`).update(value).digest('hex');
}
function fixture(
  overrides: {
    target?: Entry[];
    document?: string;
    mutateTree?: boolean;
    mutateBlob?: boolean;
    wrongCommit?: boolean;
    malformedRef?: boolean;
    redirect?: boolean;
    truncated?: boolean;
    rateLimit?: boolean;
    wrongBlobSize?: boolean;
    malformedMode?: boolean;
  } = {},
) {
  const responses = new Map<string, unknown>();
  const calls: string[] = [];
  const blob = (path: string, value: string): Entry => {
    const content = Buffer.from(value);
    const sha = hash('blob', content);
    responses.set('/git/blobs/' + sha, {
      sha,
      size: content.length + (overrides.wrongBlobSize ? 1 : 0),
      encoding: 'base64',
      content: (overrides.mutateBlob ? Buffer.alloc(content.length) : content).toString('base64'),
    });
    return { path, sha, mode: '100644', type: 'blob', size: content.length };
  };
  const tree = (path: string, entries: Entry[]): Entry => {
    const sorted = [...entries].sort((a, b) =>
      Buffer.compare(
        Buffer.from(a.path + (a.type === 'tree' ? '/' : '')),
        Buffer.from(b.path + (b.type === 'tree' ? '/' : '')),
      ),
    );
    const content = Buffer.concat(
      sorted.flatMap((e) => [
        Buffer.from(`${e.type === 'tree' ? '40000' : e.mode} ${e.path}\0`),
        Buffer.from(e.sha, 'hex'),
      ]),
    );
    const sha = hash('tree', content);
    responses.set('/git/trees/' + sha, { sha, truncated: false, tree: entries });
    return { path, sha, mode: '040000', type: 'tree' };
  };
  const file = blob(
    'SKILL.md',
    overrides.document ?? '---\nname: tiny\ndescription: tiny QA\n---\n',
  );
  const guide = blob('guide.md', 'test guide');
  const child = tree('references', [guide]);
  const target = tree('tiny', [file, child, ...(overrides.target ?? [])]);
  if (overrides.malformedMode)
    responses.set('/git/trees/' + target.sha, {
      sha: target.sha,
      truncated: false,
      tree: [{ ...file, mode: [file.mode] }, child],
    });
  if (overrides.truncated)
    responses.set('/git/trees/' + target.sha, {
      sha: target.sha,
      truncated: true,
      tree: [file, child],
    });
  const skills = tree('skills', [target]);
  // This sibling's name is not a portable file path, and it may contain arbitrarily large files.
  // It is never materialized or fetched when selecting skills/tiny.
  const root = tree('', [
    skills,
    { path: 'unused:folder', mode: '040000', type: 'tree', sha: 'b'.repeat(40) },
    {
      path: 'dataset.bin',
      sha: 'c'.repeat(40),
      mode: '100644',
      type: 'blob',
      size: 30 * 1024 * 1024,
    },
  ]);
  responses.set('/git/commits/' + revision, {
    sha: overrides.wrongCommit ? 'a'.repeat(39) + 'b' : revision,
    tree: { sha: root.sha },
  });
  responses.set('/commits/feature%2Fnew', { sha: overrides.malformedRef ? 'main' : revision });
  if (overrides.mutateTree)
    responses.set('/git/trees/' + root.sha, { sha: root.sha, truncated: false, tree: [skills] });
  const fetch = async (url: string, init: RequestInit) => {
    expect(url.startsWith(api + '/')).toBe(true);
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('error');
    expect(new URL(url).search).toBe('');
    const endpoint = url.slice(api.length);
    calls.push(endpoint);
    const value = responses.get(endpoint);
    if (!value) throw Error('unexpected GitHub request: ' + endpoint);
    if (overrides.rateLimit)
      return new Response(null, { status: 429, headers: { 'retry-after': '5' } });
    if (overrides.redirect)
      return new Response(null, { status: 302, headers: { location: 'https://invalid.test' } });
    return Response.json(value);
  };
  return { fetch, calls, root: root.sha, target: target.sha, child: child.sha, skills: skills.sha };
}

test('large checkout registers only the exact small subtree, without sibling requests or codeload', async () => {
  const f = fixture();
  const result = await acquireGithubSkillDirectory(
    'kite-test/fixtures',
    'feature/new',
    'skills/tiny',
    f,
  );
  expect(result.revision).toBe(revision);
  expect([...result.files.keys()].sort()).toEqual([
    'skills/tiny/SKILL.md',
    'skills/tiny/references/guide.md',
  ]);
  expect(f.calls.slice(0, 5)).toEqual([
    '/commits/feature%2Fnew',
    '/git/commits/' + revision,
    '/git/trees/' + f.root,
    '/git/trees/' + f.skills,
    '/git/trees/' + f.target,
  ]);
  expect(f.calls.filter((url) => url.startsWith('/git/blobs/'))).toHaveLength(2);
  expect(f.calls).not.toContain('/git/trees/' + 'b'.repeat(40));
});

test('exact root mode retains repository-root semantics; an oversized sibling is no longer ignored', async () => {
  const f = fixture();
  await expect(
    acquireGithubSkillDirectory('kite-test/fixtures', revision, '', f),
  ).rejects.toThrow();
  expect(f.calls[0]).toBe('/git/commits/' + revision);
  expect(f.calls.some((url) => url.startsWith('/git/blobs/'))).toBe(false);
});

test.each([
  'wrongCommit',
  'mutateTree',
  'mutateBlob',
  'malformedRef',
  'redirect',
  'truncated',
  'wrongBlobSize',
  'malformedMode',
] as const)('does not accept mismatched GitHub evidence: %s', async (flag) => {
  const f = fixture({ [flag]: true });
  await expect(
    acquireGithubSkillDirectory('kite-test/fixtures', 'feature/new', 'skills/tiny', f),
  ).rejects.toThrow();
});

test.each([
  { path: 'link', mode: '120000', type: 'blob', sha: 'e'.repeat(40), size: 7 },
  { path: 'submodule', mode: '160000', type: 'commit', sha: 'e'.repeat(40) },
  { path: 'con.txt', mode: '100644', type: 'blob', sha: 'e'.repeat(40), size: 7 },
  { path: 'skill.md', mode: '100644', type: 'blob', sha: 'e'.repeat(40), size: 7 },
  { path: 'REFERENCES', mode: '100644', type: 'blob', sha: 'e'.repeat(40), size: 7 },
  { path: 'large.bin', mode: '100644', type: 'blob', sha: 'e'.repeat(40), size: 9 * 1024 * 1024 },
] as const)('rejects unsafe selected entries: $path', async (entry) => {
  const f = fixture({ target: [entry] });
  await expect(
    acquireGithubSkillDirectory('kite-test/fixtures', revision, 'skills/tiny', f),
  ).rejects.toThrow();
  expect(f.calls.some((url) => url.startsWith('/git/blobs/'))).toBe(false);
});

test.each([
  'skills/../tiny',
  'skills//tiny',
  '/skills/tiny',
  'skills/tiny/.',
])('rejects malformed selected directory %s before network', async (path) => {
  const f = fixture();
  await expect(
    acquireGithubSkillDirectory('kite-test/fixtures', revision, path, f),
  ).rejects.toThrow();
  expect(f.calls).toEqual([]);
});

test('old plugin marketplace still attempts its bounded whole-repo archive', async () => {
  const seen: string[] = [];
  await expect(
    acquireGithubPlugin('kite-test/fixtures', revision, {
      fetch: async (url) => {
        seen.push(url);
        return new Response('placeholder', {
          headers: { 'content-length': String(20 * 1024 * 1024) },
        });
      },
    }),
  ).rejects.toThrow('plugin_github_download_limit');
  expect(seen).toEqual(['https://codeload.github.com/kite-test/fixtures/tar.gz/' + revision]);
});

test('public GitHub limits leave the registration retryable, with no retries or blob requests', async () => {
  const f = fixture({ rateLimit: true });
  await expect(
    acquireGithubSkillDirectory('kite-test/fixtures', revision, 'skills/tiny', f),
  ).rejects.toThrow('github_skill_rate_limited');
  expect(f.calls).toEqual(['/git/commits/' + revision]);
});

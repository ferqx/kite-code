import { expect, test } from 'bun:test';
import type { WebNetworkPort } from '@kite-ai/agent/web-fetch';
import { acquireRemoteSkillDocument } from '../../src/remote-skill-document';

const url = 'https://example.com/SKILL.md';
const binding = { executionId: 'e', sessionId: 's', originStoreId: 'o' };
const options = {
  signal: new AbortController().signal,
  admitHop: async () => ({ allowed: true, revision: 'v1' }),
};
const fixture = (
  body: Uint8Array,
  contentType = 'text/markdown',
  status = 200,
): WebNetworkPort => ({
  async request(hop) {
    expect(hop).toEqual({ ...binding, originalUrl: url, url, resource: 'page', hop: 0 });
    return {
      status,
      contentType,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(body);
          controller.close();
        },
      }),
      addresses: [],
      admissionRevision: 'v1',
    };
  },
});

test('preserves only exact fetched UTF-8 document bytes', async () => {
  const bytes = Buffer.from('---\r\nname: sample\r\n---\r\n你好');
  const result = await acquireRemoteSkillDocument(url, binding, options, fixture(bytes));
  expect(result.url).toBe(url);
  expect(Buffer.compare(result.bytes, bytes)).toBe(0);
});

test('does not follow redirects or admit HTML, invalid UTF-8 or oversized bodies', async () => {
  for (const port of [
    fixture(Buffer.from('not followed'), 'text/plain', 302),
    fixture(Buffer.from('<html>'), 'text/html'),
    fixture(Uint8Array.of(255)),
    fixture(new Uint8Array(1024 * 1024 + 1)),
  ])
    await expect(acquireRemoteSkillDocument(url, binding, options, port)).rejects.toThrow();
});

test('denies malformed, credential-bearing and non-HTTPS targets before a request', async () => {
  for (const value of [
    'http://example.com/SKILL.md',
    'https://me:secret@example.com/SKILL.md',
    'https://example.com/SKILL.md?token=secret',
    'https://example.com/SKILL.md#fragment',
    'https://example.com:9443/SKILL.md',
  ])
    await expect(
      acquireRemoteSkillDocument(value, binding, options, {
        async request() {
          throw Error('unexpected network');
        },
      }),
    ).rejects.toThrow('remote_skill_url_invalid');
});

test('real pinned transport rejects private and mapped loopback destinations without connecting', async () => {
  for (const host of ['127.0.0.1', '[::ffff:127.0.0.1]', '169.254.169.254'])
    await expect(
      acquireRemoteSkillDocument(`https://${host}/SKILL.md`, binding, options),
    ).rejects.toThrow();
});

test('pre-aborted transfer never talks to a transport', async () => {
  const controller = new AbortController();
  controller.abort(Error('test_abort'));
  await expect(
    acquireRemoteSkillDocument(
      url,
      binding,
      { ...options, signal: controller.signal },
      {
        async request() {
          throw Error('unexpected network');
        },
      },
    ),
  ).rejects.toThrow('test_abort');
});

import { expect, test } from 'bun:test';
import { X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import { validateMcpSourceEntry } from '@kite-ai/agent/mcp-entry';
import {
  appConnectionConfig,
  memosCredential,
  obsidianCredential,
  pluginApps,
} from '@kite-ai/plugins/releases';
import { McpConnectionManager } from '../../src/mcp-connection-manager';
import { serviceCertificate } from '../../src/mcp-service-certificate';

test('a pending discovery cannot publish after disconnect and duplicate stops share cleanup', async () => {
  const manager = new McpConnectionManager<{ controller: AbortController }>();
  const slot = { controller: new AbortController() };
  manager.publish('id', slot);
  let count = 0;
  const cleanup = async () => {
    count++;
  };
  const read = manager.discover(
    'id',
    slot,
    async () => ['stale'],
    () => {},
  );
  const done = manager.retire('id', slot, cleanup);
  expect(manager.retire('id', slot, cleanup)).toBe(done);
  await expect(read).rejects.toThrow();
  await done;
  expect(count).toBe(1);
  expect(manager.has('id')).toBe(false);
});
test('unknown stop retains the owner and prevents replacement', async () => {
  const manager = new McpConnectionManager<{ controller: AbortController }>();
  const slot = { controller: new AbortController() };
  manager.publish('s', slot);
  await expect(
    manager.retire('s', slot, async () => {
      throw Error('unknown');
    }),
  ).rejects.toThrow('unknown');
  expect(() => manager.publish('s', { controller: new AbortController() })).toThrow();
});
test('only approved endpoints select a bundled adapter', () => {
  for (const app of pluginApps) {
    for (const release of app.releases)
      expect(appConnectionConfig('kite-apps:' + app.id, release.endpoint)?.endpoint).toBe(
        release.endpoint,
      );
    expect(appConnectionConfig('kite-apps:' + app.id, 'https://other.invalid/')).toBeUndefined();
  }
});
test('a public certificate stays bound to HTTPS and outside the bearer token', () => {
  const cert = new X509Certificate(rootCertificates[0]!);
  const certificate = cert.raw.toString('base64');
  const url = 'https://127.0.0.1:27124/mcp/';
  const entry = { type: 'http', url, certificate };
  validateMcpSourceEntry(entry);
  expect(serviceCertificate(certificate, new URL(url))).toBe(cert.toString());
  expect(obsidianCredential('obsidian:tls:' + certificate + '|obsidian:' + url + '|key')).toEqual({
    certificate,
    endpoint: url,
    token: 'key',
  });
  expect(memosCredential('tls:' + certificate + '|https://notes.example.com/mcp|key')?.token).toBe(
    'key',
  );
  expect(obsidianCredential('obsidian:tls:' + certificate + '|obsidian:auto|key')).toBeUndefined();
  expect(() => validateMcpSourceEntry({ ...entry, url: 'http://example.org' })).toThrow();
  expect(() => validateMcpSourceEntry({ ...entry, certificate: 'invalid' })).toThrow();
  expect(() =>
    validateMcpSourceEntry({ ...entry, auth: { type: 'none' }, bearerTokenEnv: 'TOKEN' }),
  ).toThrow();
});

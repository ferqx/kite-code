import { expect, test } from 'bun:test';
import { createWordPressPublicFetch } from '../../src/wordpress-public-network';

const site = 'https://site.example/';
const account = new URL('wp-json/wp/v2/users/me', site);
const get = {
  method: 'GET',
  redirect: 'manual' as const,
  headers: { authorization: 'Basic Zml4dHVyZQ==' },
};

test.each([
  'http://site.example/wp-json/wp/v2/users/me',
  'https://site.example:8443/wp-json/wp/v2/users/me',
  'https://user@site.example/wp-json/wp/v2/users/me',
  'https://site.example/wp-json/wp/v2/media',
  'https://site.example/wp-json/wp/v2/posts/420',
  'https://other.example/wp-json/wp/v2/users/me',
  'https://site.example/other/wp-json/wp/v2/users/me',
])('WordPress egress rejects unapproved URLs before resolving a host: %s', async (url) => {
  let lookups = 0;
  const request = createWordPressPublicFetch({
    async resolveAddresses() {
      lookups++;
      return [];
    },
  });
  await expect(request(site, new URL(url), get)).rejects.toThrow(
    'wordpress_network_destination_denied',
  );
  expect(lookups).toBe(0);
});

test('WordPress egress rejects unexpected methods, redirects and request bodies', async () => {
  const request = createWordPressPublicFetch({
    async resolveAddresses() {
      throw Error('unexpected DNS');
    },
  });
  for (const init of [
    { ...get, method: 'DELETE' },
    { ...get, method: 'POST', body: '{}' },
    { ...get, body: '{}' },
    { ...get, redirect: 'follow' as const },
  ])
    await expect(request(site, account, init)).rejects.toThrow(
      'wordpress_network_destination_denied',
    );
});

test.each([
  '127.0.0.1',
  '192.168.1.1',
  '169.254.169.254',
  'fd00::f1',
  '::ffff:127.0.0.1',
])('WordPress egress blocks DNS records outside public networks: %s', async (address) => {
  const request = createWordPressPublicFetch({
    async resolveAddresses() {
      return [
        { address: '8.8.8.8', family: 4 },
        { address, family: address.includes(':') ? 6 : 4 },
      ];
    },
    async networkPolicy() {
      throw Error('unexpected transport planning');
    },
  });
  await expect(request(site, account, get)).rejects.toThrow('wordpress_network_destination_denied');
});

test('WordPress egress never asks the network to resolve for a pre-aborted request', async () => {
  const controller = new AbortController();
  controller.abort();
  let resolved = false;
  const request = createWordPressPublicFetch({
    async resolveAddresses() {
      resolved = true;
      return [];
    },
  });
  await expect(request(site, account, { ...get, signal: controller.signal })).rejects.toThrow();
  expect(resolved).toBe(false);
});

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mcpConnectionReviewTransport } from '../../src/mcp-connection-review-facts';

test('connection review exposes only verified local path arguments and flag names; no environment, secrets or URL routes', () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-mcp-facts-'));
  const script = join(root, 'adapter.js'),
    hidden = join(root, 'secret-file');
  writeFileSync(script, '');
  writeFileSync(hidden, '');
  try {
    const facts = mcpConnectionReviewTransport({
      type: 'stdio',
      command: process.execPath,
      cwd: root,
      args: [
        script,
        '--token',
        hidden,
        '--safe',
        'SECRET_RAW_ARGUMENT',
        '--password=SECRET_FLAG_ARGUMENT',
      ],
      env: { API_KEY: 'SECRET_ENV_VALUE' },
    });
    expect(facts).toMatchObject({
      kind: 'stdio',
      invocationPath: process.execPath,
      cwd: root,
      arguments: [
        { index: 0, kind: 'file', path: script },
        { index: 1, kind: 'flag', name: '--token' },
        { index: 2, kind: 'redacted' },
        { index: 3, kind: 'flag', name: '--safe' },
        { index: 4, kind: 'redacted' },
        { index: 5, kind: 'redacted' },
      ],
    });
    expect(JSON.stringify(facts)).not.toContain(hidden);
    expect(JSON.stringify(facts)).not.toContain('SECRET_');
    const endpoint = mcpConnectionReviewTransport({
      type: 'http',
      url: 'https://user:SECRET@api.example.test:8443/private/SECRET?token=SECRET',
    });
    expect(endpoint).toEqual({
      kind: 'http',
      protocol: 'https:',
      hostname: 'api.example.test',
      port: '8443',
      urlPathQueryAndCredentialsOmitted: true,
    });
    expect(JSON.stringify(endpoint)).not.toContain('SECRET');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const unixTest = process.platform === 'win32' ? test.skip : test;
unixTest(
  'generic local Unix socket argument is identified by OS stat, not by a flag or source name',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-mcp-socket-facts-'));
    // macOS Unix socket names have a short path limit; /tmp is intentionally short.
    const socket = join('/tmp', `kite-mcp-facts-${crypto.randomUUID().slice(0, 12)}.sock`);
    const server = createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(socket, resolve);
      });
      const facts = mcpConnectionReviewTransport({
        type: 'stdio',
        command: process.execPath,
        cwd: root,
        args: ['--endpoint', socket, 'opaque-secret'],
        env: {},
      });
      expect(facts).toMatchObject({
        networkAccess: 'unknown',
        arguments: [
          { index: 0, kind: 'flag', name: '--endpoint' },
          { index: 1, kind: 'socket', path: socket },
          { index: 2, kind: 'redacted' },
        ],
      });
      expect(JSON.stringify(facts)).not.toContain('opaque-secret');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    }
  },
);

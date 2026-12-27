import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixturePermissions } from '../../../../../tests/fixtures/test-filesystem';
import { readConfigurationFile, updateConfigurationFile } from '../../../src/config/files';
import { readMcpSources } from '../../../src/config/mcp-sources';
import { closePrivate, fingerprint, openPrivate } from '../../../src/maintenance/files';
import {
  acquireProfileAccess,
  acquireSessionLock,
  resolveProfile,
} from '../../../src/platform/profile';
import { createWindowsArtifactTemporary } from '../../../src/platform/windows-artifact-files';
import {
  defaultWindowsPathSecurity,
  privateDirectory,
} from '../../../src/platform/windows-path-security';
import { openSqliteStore } from '../../../src/sqlite';

test.skipIf(process.platform === 'win32')(
  'POSIX and Node import do not load a Windows DLL or acquire path authority',
  async () => {
    expect(defaultWindowsPathSecurity()).toBeUndefined();
    const root = mkdtempSync(join(tmpdir(), 'kite-windows-lazy-'));
    try {
      const result = await Bun.build({
        entrypoints: [
          fileURLToPath(new URL('../../../src/platform/windows-path-security.ts', import.meta.url)),
        ],
        target: 'node',
        outdir: root,
        packages: 'external',
      });
      expect(result.success).toBe(true);
      const probe = spawnSync(
        'node',
        [
          '--input-type=module',
          '-e',
          `const m=await import(${JSON.stringify(pathToFileURL(join(root, 'windows-path-security.js')).href)});if(m.defaultWindowsPathSecurity()!==undefined)throw Error('unexpected authority')`,
        ],
        { encoding: 'utf8' },
      );
      expect(probe.status).toBe(0);
      expect(probe.stderr).toBe('');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

// This is native Windows qualification, never an emulation or optional availability skip.
test.skipIf(process.platform !== 'win32')(
  'configuration body handles retain private leaf, hardlink, UTF8, bounds and host override checks',
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-windows-config-body-')));
    const directory = join(root, 'private');
    const native = defaultWindowsPathSecurity()!;
    try {
      privateDirectory(directory);
      const path = join(directory, 'config.jsonc');
      native.writePrivateFile(path, Buffer.from('{"value":1}'));
      const privateOptions = { path, windowsPathPolicy: 'private' as const };
      expect(readConfigurationFile(privateOptions).value).toEqual({ value: 1 });
      expect(() => readConfigurationFile({ ...privateOptions, maxBytes: 1 })).toThrow(
        'configuration_limit',
      );
      const alias = join(directory, 'alias');
      linkSync(path, alias);
      try {
        expect(() => readConfigurationFile(privateOptions)).toThrow('windows_path_security_denied');
        expect(() => readConfigurationFile({ path })).toThrow('windows_path_security_denied');
      } finally {
        unlinkSync(alias);
      }
      writeFileSync(path, Buffer.from([0xff]));
      expect(() => readConfigurationFile(privateOptions)).toThrow('configuration_unavailable');
      writeFileSync(path, '{"value":1}');
      const denial = Error('additional_host_denial');
      expect(() =>
        readConfigurationFile({
          ...privateOptions,
          windowsPathSecurity: {
            ...native,
            verifyFile() {
              throw denial;
            },
          },
        }),
      ).toThrow(denial);
      const widened = spawnSync('icacls.exe', [path, '/grant', '*S-1-1-0:(F)'], {
        encoding: 'utf8',
      });
      expect(widened.status).toBe(0);
      expect(() => readConfigurationFile(privateOptions)).toThrow('windows_path_security_denied');
      expect(readConfigurationFile({ path }).value).toEqual({ value: 1 });
      expect(() => native.verifyFile(path)).toThrow('windows_path_security_denied');
      expect(readFileSync(path, 'utf8')).toBe('{"value":1}');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== 'win32')(
  'default native private Profile/Worker/WAL/config and cold logs retain their real ACL and identities',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-windows-native-'));
    const options = { dataRoot: join(root, 'data'), profile: 'owned' };
    const native = defaultWindowsPathSecurity()!;
    let store: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
    try {
      store = await openSqliteStore(options);
      const storeId = (await store.getMetadata()).storeId;
      await store.createWorkspace({
        expectedStoreId: storeId,
        id: 'w',
        rootUri: new URL(`file:///${root.replaceAll('\\', '/')}`).href,
        name: 'owned',
      });
      await store.createSession({
        expectedStoreId: storeId,
        subjectId: 'owner',
        commandId: 'create',
        sessionId: 's',
        workspaceId: 'w',
        title: 'owned',
      });
      await store.acceptCommand({
        expectedStoreId: storeId,
        subjectId: 'owner',
        commandId: 'work',
        sessionId: 's',
        request: { kind: 'run.start', content: 'private original input' },
      });
      const page = await store.getSessionLogs({
        expectedStoreId: storeId,
        subjectId: 'owner',
        sessionId: 's',
        afterCursor: '0',
      });
      expect(page.entries.some((entry) => entry.objectId === 'work')).toBe(true);
      expect(JSON.stringify(page)).not.toContain('private original input');
      const paths = resolveProfile(options);
      for (const path of [
        paths.dataRoot,
        join(paths.dataRoot, '.coordination'),
        paths.coordinationPath,
        paths.profilePath,
      ])
        expect(() => native.verifyDirectory(path)).not.toThrow();
      for (const suffix of ['', '-wal', '-shm']) {
        expect(existsSync(paths.databasePath + suffix)).toBe(true);
        expect(() => native.verifyFile(paths.databasePath + suffix)).not.toThrow();
      }
      const access = acquireProfileAccess(options);
      try {
        const lock = acquireSessionLock(access, 's');
        try {
          expect(() => acquireSessionLock(access, 's')).toThrow();
        } finally {
          lock.release();
        }
      } finally {
        access.lock.release();
      }
      const config = join(paths.profilePath, 'config.jsonc');
      const missing = readConfigurationFile({ path: config });
      const changed = updateConfigurationFile({
        path: config,
        ifMatch: missing.etag,
        operations: [{ kind: 'set', path: ['test'], value: true }],
      });
      expect(changed.value.test).toBe(true);
      expect(() => native.verifyFile(config)).not.toThrow();
      await store.close();
      store = undefined;
      const original = readFileSync(paths.databasePath);
      linkSync(paths.databasePath, join(root, 'hardlink'));
      try {
        let denied = false;
        try {
          store = await openSqliteStore({ ...options, mode: 'readonly' });
        } catch {
          denied = true;
        }
        expect(denied).toBe(true);
      } finally {
        unlinkSync(join(root, 'hardlink'));
      }
      symlinkSync(paths.profilePath, join(root, 'junction'), 'junction');
      try {
        expect(() => native.verifyDirectory(join(root, 'junction'))).toThrow();
      } finally {
        unlinkSync(join(root, 'junction'));
      }
      store = await openSqliteStore({ ...options, mode: 'readonly' });
      const before = (await store.getMetadata()).lastChangeCursor;
      const cold = await store.getSessionLogs({
        expectedStoreId: storeId,
        subjectId: 'owner',
        sessionId: 's',
        afterCursor: '0',
        upperCursor: page.upperCursor,
      });
      expect(cold.entries).toEqual(page.entries);
      expect((await store.getMetadata()).lastChangeCursor).toBe(before);
      expect(readFileSync(paths.databasePath)).toEqual(original);
    } finally {
      await store?.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
  10000,
);

test.skipIf(process.platform !== 'win32')(
  'maintenance native readers pin the original file and ancestors, retain readonly media and release after close',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-windows-maintenance-pins-'));
    const directory = join(root, 'private');
    const native = defaultWindowsPathSecurity()!;
    try {
      privateDirectory(directory);
      const path = join(directory, 'metadata');
      native.writePrivateFile(path, Buffer.from('original metadata'));
      const fd = openPrivate(path);
      try {
        expect(() => writeFileSync(path, 'changed')).toThrow();
        expect(() => renameSync(path, join(directory, 'replaced'))).toThrow();
        expect(() => renameSync(directory, join(root, 'moved'))).toThrow();
        expect(fingerprint(path).byteLength).toBe('17');
        expect(readFileSync(path, 'utf8')).toBe('original metadata');
      } finally {
        closePrivate(fd);
      }
      native.syncPrivateFile(path);
      native.movePrivateEntry(path, join(directory, 'moved'));
      expect(existsSync(path)).toBe(false);
      expect(readFileSync(join(directory, 'moved'), 'utf8')).toBe('original metadata');
      native.writePrivateFile(path, Buffer.from('replacement'));
      expect(() => native.movePrivateEntry(path, join(directory, 'moved'))).toThrow();
      native.movePrivateEntry(path, join(directory, 'moved'), true);
      expect(readFileSync(join(directory, 'moved'), 'utf8')).toBe('replacement');

      const bytes = Buffer.from('immutable media');
      const hash = createHash('sha256').update(bytes).digest('hex');
      const output = createWindowsArtifactTemporary(directory);
      try {
        output.write(bytes);
        output.publish(hash, String(bytes.length));
      } finally {
        output.close();
      }
      const media = join(directory, 'blobs', hash.slice(0, 2), hash);
      expect(() => native.retainPrivateFile(media)).toThrow();
      expect(() => native.syncPrivateFile(media)).toThrow();
      expect(fingerprint(media, undefined, true)).toEqual({
        sha256: hash,
        byteLength: String(bytes.length),
      });
      const pin = native.retainReadOnlyFile(media);
      try {
        expect(() => writeFileSync(media, 'mutable')).toThrow();
        expect(() => renameSync(media, join(directory, 'foreign'))).toThrow();
        pin.verify();
      } finally {
        pin.close();
      }
      expect(readFileSync(media)).toEqual(bytes);

      const metadata = join(directory, 'moved');
      linkSync(metadata, join(directory, 'alias'));
      try {
        expect(() => openPrivate(metadata)).toThrow();
      } finally {
        unlinkSync(join(directory, 'alias'));
      }
      const widened = spawnSync('icacls.exe', [metadata, '/grant', '*S-1-1-0:(F)'], {
        encoding: 'utf8',
      });
      expect(widened.status).toBe(0);
      expect(() => openPrivate(metadata)).toThrow();
      expect(() => native.syncPrivateFile(metadata)).toThrow();
      expect(readFileSync(metadata, 'utf8')).toBe('replacement');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== 'win32')(
  'unsafe existing ACL is rejected without repair or profile creation',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-windows-broad-'));
    try {
      // This ordinary OS-created temp directory intentionally retains its inherited ACL.
      expect(() => defaultWindowsPathSecurity()!.verifyDirectory(root)).toThrow();
      expect(() => resolveProfile({ dataRoot: root, profile: 'owned' })).toThrow();
      expect(existsSync(join(root, '.coordination'))).toBe(false);
      const owned = join(root, 'private');
      privateDirectory(owned);
      expect(() => defaultWindowsPathSecurity()!.verifyDirectory(owned)).not.toThrow();
      const file = join(owned, 'unsafe-existing');
      defaultWindowsPathSecurity()!.createFile(file);
      const changed = spawnSync('icacls.exe', [file, '/grant', '*S-1-1-0:(F)'], {
        encoding: 'utf8',
      });
      expect(changed.status).toBe(0);
      expect(() => defaultWindowsPathSecurity()!.verifyFile(file)).toThrow();
      expect(() => defaultWindowsPathSecurity()!.secureFile(file)).toThrow();
      // secureFile is verification, not ACL repair: the native denial remains afterwards.
      expect(() => defaultWindowsPathSecurity()!.verifyFile(file)).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== 'win32')(
  'ordinary inherited-ACL Workspace absent/read/edit and project declarations do not become private grants',
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-windows-workspace-')));
    fixturePermissions(root, 0o777);
    const native = defaultWindowsPathSecurity()!;
    try {
      native.verifyScopeDirectory(root);
      expect(() => native.verifyDirectory(root)).toThrow();
      const aclBefore = spawnSync('icacls.exe', [root], { encoding: 'utf8' });
      expect(() =>
        native.writePrivateFile(join(root, 'private-parent.txt'), Buffer.from('private')),
      ).toThrow();
      const scoped = join(root, 'scope-parent.txt');
      native.writeScopeFile(scoped, Buffer.from('scoped private bytes'));
      expect(() => native.verifyFile(scoped)).not.toThrow();
      expect(readFileSync(scoped, 'utf8')).toBe('scoped private bytes');
      expect(aclBefore.status).toBe(0);
      const path = join(root, 'kite-agent.jsonc');
      expect(readConfigurationFile({ path }).exists).toBe(false);
      const original = '// keep comment\r\n{"unknown":{"keep":1},"tools":[]}\r\n';
      writeFileSync(path, original);
      const document = readConfigurationFile({ path });
      expect(document.value.unknown).toEqual({ keep: 1 });
      expect(() => readConfigurationFile({ path, windowsPathPolicy: 'private' })).toThrow();
      const changed = updateConfigurationFile({
        path,
        ifMatch: document.etag,
        operations: [{ kind: 'set', path: ['tools'], value: [{ id: 'Files.read' }] }],
      });
      expect(changed.value.tools).toEqual([{ id: 'Files.read' }]);
      expect(readFileSync(path, 'utf8')).toContain('// keep comment');
      expect(readFileSync(path, 'utf8')).toContain('\r\n');
      expect(() => native.verifyFile(`${path}.lock`)).not.toThrow();
      expect(() => native.verifyFile(path)).not.toThrow();
      const aclAfter = spawnSync('icacls.exe', [root], { encoding: 'utf8' });
      expect(aclAfter.status).toBe(0);
      expect(aclAfter.stdout).toBe(aclBefore.stdout);
      expect(() => native.verifyDirectory(root)).toThrow();

      const profilePath = join(root, 'profile');
      privateDirectory(profilePath);
      native.writePrivateFile(
        join(profilePath, 'mcp.json'),
        Buffer.from(
          JSON.stringify({
            mcpServers: {
              same: { type: 'http', url: 'https://example.test/user', auth: { type: 'none' } },
            },
          }),
        ),
      );
      mkdirSync(join(root, '.kite-code'));
      const project = join(root, '.kite-code', 'mcp.json');
      writeFileSync(
        project,
        JSON.stringify({
          mcpServers: {
            same: { type: 'http', url: 'https://example.test/project', auth: { type: 'none' } },
          },
        }),
      );
      const options = {
        profilePath,
        userRoot: profilePath,
        workspacePath: root,
        scope: { profileId: 'owned', storeId: 'store', sessionId: 's', workspaceId: 'w' },
      };
      const sources = readMcpSources(options);
      expect(sources.user.error).toBeNull();
      expect(sources.workspace?.error).toBeNull();
      // Both declarations retain their source identity. The pending project
      // declaration still shadows the user declaration for a bare name.
      expect(sources.registry.servers).toHaveLength(2);
      expect(sources.registry.servers[0]).toMatchObject({
        name: 'same',
        source: { kind: 'workspace' },
        admitted: false,
        reason: 'mcp_project_approval_pending',
      });
      expect(sources.registry.servers[1]).toMatchObject({
        name: 'same',
        source: { kind: 'user' },
        admitted: true,
      });
      expect(sources.registry.servers[0]?.id).not.toBe(sources.registry.servers[1]?.id);
      // The exact same broad source ACL cannot become private approval metadata authority.
      writeFileSync(join(profilePath, 'mcp-approvals.json'), '{}');
      const widened = spawnSync(
        'icacls.exe',
        [join(profilePath, 'mcp-approvals.json'), '/grant', '*S-1-1-0:(F)'],
        { encoding: 'utf8' },
      );
      expect(widened.status).toBe(0);
      expect(readMcpSources(options).approvals.error).toBe('mcp_source_unavailable');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== 'win32')(
  'Workspace publication rejects actual path replacement after final host validation without overwriting the replacement',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-windows-path-replace-'));
    try {
      const path = join(root, 'kite-agent.jsonc'),
        saved = join(root, 'original.jsonc'),
        foreign = join(root, 'foreign.jsonc');
      writeFileSync(path, '{"value":1}');
      writeFileSync(foreign, '{"foreign":true}');
      const original = readConfigurationFile({ path });
      expect(() =>
        updateConfigurationFile({
          path,
          ifMatch: original.etag,
          operations: [{ kind: 'set', path: ['value'], value: 2 }],
          validatePublication() {
            renameSync(path, saved);
            linkSync(foreign, path);
          },
        }),
      ).toThrow();
      expect(readFileSync(foreign, 'utf8')).toBe('{"foreign":true}');
      expect(readFileSync(path, 'utf8')).toBe('{"foreign":true}');
      expect(readFileSync(saved, 'utf8')).toBe('{"value":1}');
      unlinkSync(path);
      renameSync(saved, path);
      const alias = join(root, 'alias');
      symlinkSync(root, alias, 'junction');
      try {
        expect(() => readConfigurationFile({ path: join(alias, 'absent.jsonc') })).toThrow();
      } finally {
        unlinkSync(alias);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

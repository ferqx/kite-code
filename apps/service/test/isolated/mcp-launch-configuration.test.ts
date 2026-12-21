import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { assertMcpLaunchCommandIdentity } from '../../../../packages/agent/src/mcp/launch-command-identity';
import { resolveMcpLaunchEntry } from '../../src/mcp-launch-configuration';

test('a named launcher resolves only through explicit absolute PATH directories and keeps argv separate', () => {
  const entry = resolveMcpLaunchEntry(
    { type: 'stdio', command: basename(process.execPath), args: ['two words', 'quote"value'] },
    (name) => (name === 'PATH' ? ['.', dirname(process.execPath)].join(delimiter) : undefined),
  );
  expect(entry).toMatchObject({
    type: 'stdio',
    command: process.execPath,
    ...(process.execPath !== realpathSync.native(process.execPath)
      ? { commandTarget: realpathSync.native(process.execPath) }
      : {}),
    args: ['two words', 'quote"value'],
  });
});
test('a relative PATH entry cannot turn the current working directory into launcher authority', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-mcp-path-'))),
    prior = process.cwd();
  const name = process.platform === 'win32' ? 'probe.exe' : 'probe';
  try {
    writeFileSync(join(root, name), 'synthetic-not-executed', { mode: 0o700 });
    process.chdir(root);
    expect(() =>
      resolveMcpLaunchEntry({ type: 'stdio', command: name }, (key) =>
        key === 'PATH' ? '.' : undefined,
      ),
    ).toThrow('mcp_command_not_found');
  } finally {
    process.chdir(prior);
    rmSync(root, { recursive: true, force: true });
  }
});

test('an absolute canonical binary remains unchanged and cwd is independently canonicalized', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-mcp-direct-')));
  try {
    mkdirSync(join(root, 'actual'));
    const command = realpathSync.native(process.execPath);
    const entry = resolveMcpLaunchEntry({
      type: 'stdio',
      command,
      args: ['a b'],
      cwd: join(root, 'actual'),
    });
    expect(entry).toEqual({
      type: 'stdio',
      command,
      args: ['a b'],
      cwd: realpathSync.native(join(root, 'actual')),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')(
  'POSIX symlink invocation keeps its name, seals real target, and a retarget is rejected before launch',
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-mcp-link-')));
    try {
      const initial = join(root, 'initial'),
        replacement = join(root, 'replacement'),
        command = join(root, 'invocation'),
        cwd = join(root, 'cwd');
      writeFileSync(initial, '#!/bin/sh\nprintf "%s" original\n', { mode: 0o700 });
      writeFileSync(replacement, '#!/bin/sh\nprintf "%s" replaced\n', { mode: 0o700 });
      mkdirSync(cwd);
      symlinkSync(initial, command);
      const entry = resolveMcpLaunchEntry({ type: 'stdio', command, cwd, args: ['two words'] });
      if (entry.type !== 'stdio') throw Error('unexpected transport');
      expect(entry).toEqual({
        type: 'stdio',
        command,
        commandTarget: realpathSync.native(initial),
        cwd,
        args: ['two words'],
      });
      assertMcpLaunchCommandIdentity(entry.command, entry.commandTarget);
      expect(spawnSync(entry.command, entry.args, { cwd, encoding: 'utf8' }).stdout).toBe(
        'original',
      );
      unlinkSync(command);
      symlinkSync(replacement, command);
      expect(() => assertMcpLaunchCommandIdentity(entry.command, entry.commandTarget)).toThrow(
        'mcp_source_conflict',
      );
      // A UI caller cannot forge the target metadata.
      expect(() =>
        resolveMcpLaunchEntry({ type: 'stdio', command, commandTarget: replacement }),
      ).toThrow('mcp_source_mutation_invalid');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

const python = Bun.which('python3');
test.skipIf(process.platform === 'win32' || !python)(
  'a real symlink-based Python venv retains its site packages after configuration resolution',
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-mcp-venv-')));
    try {
      const venv = join(root, 'venv'),
        command = join(venv, 'bin', 'python');
      const created = spawnSync(python!, ['-m', 'venv', '--symlinks', '--without-pip', venv], {
        encoding: 'utf8',
      });
      expect(created.status).toBe(0);
      const path = spawnSync(
        command,
        ['-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'],
        { encoding: 'utf8' },
      );
      expect(path.status).toBe(0);
      const marker = 'kite_mcp_venv_identity_probe';
      writeFileSync(join(path.stdout.trim(), `${marker}.py`), 'VALUE = "owned-venv"\n');
      const args = ['-c', `import ${marker} as probe; print(probe.VALUE)`];
      const entry = resolveMcpLaunchEntry({ type: 'stdio', command, args, cwd: root });
      if (entry.type !== 'stdio') throw Error('unexpected transport');
      expect(entry.command).toBe(command);
      expect(entry.commandTarget).toBe(realpathSync.native(command));
      expect(entry.commandTarget).not.toBe(command);
      assertMcpLaunchCommandIdentity(entry.command, entry.commandTarget);
      const good = spawnSync(entry.command, entry.args, { cwd: entry.cwd, encoding: 'utf8' });
      expect(good.status).toBe(0);
      expect(String(good.stdout).trim()).toBe('owned-venv');
      const oldBroken = spawnSync(entry.commandTarget!, entry.args, {
        cwd: root,
        encoding: 'utf8',
      });
      expect(oldBroken.status).not.toBe(0);
      expect(oldBroken.stderr).toContain('ModuleNotFoundError');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  20_000,
);

test.skipIf(process.platform !== 'win32')(
  'Windows still rejects arbitrary command scripts while preserving direct native EXE',
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-mcp-windows-')));
    try {
      const bad = join(root, 'probe.cmd');
      writeFileSync(bad, '@echo off\r\n');
      expect(() => resolveMcpLaunchEntry({ type: 'stdio', command: bad })).toThrow(
        'mcp_command_launcher_unsupported',
      );
      const command = realpathSync.native(process.execPath);
      expect(resolveMcpLaunchEntry({ type: 'stdio', command })).toEqual({ type: 'stdio', command });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

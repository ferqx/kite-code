import { expect, test } from 'bun:test';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { windowsBundledOfficeLaunch } from '../../../src/jobs/officecli-runtime';
import { discoverWindowsPowerShell } from '../../../src/jobs/windows-powershell';

import { planBundledOfficeRead } from '../../../src/permissions/office-cli-read';
import { createShellCommandPolicy } from '../../../src/permissions/shell-command-policy';

test.skipIf(process.platform === 'win32')(
  'OfficeCLI classifier only admits verified plain local reads',
  async () => {
    const parent = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-office-proof-')));
    try {
      const root = join(parent, 'workspace');
      const bin = join(parent, 'package');
      const path = join(bin, 'officecli');
      const protectedPath = join(root, 'protected-documents');
      mkdirSync(root);
      mkdirSync(protectedPath);
      const file = join(root, 'local document.docx');
      writeFileSync(file, 'input');
      writeFileSync(join(root, 'hardlink.docx'), 'fixture');
      linkSync(join(root, 'hardlink.docx'), join(parent, 'outside-link.docx'));
      writeFileSync(join(root, '.private.docx'), 'private');
      writeFileSync(join(protectedPath, 'private.docx'), 'private');
      writeFileSync(join(parent, 'external.docx'), 'private');
      symlinkSync(file, join(root, 'alias.docx'));
      const policy = await createShellCommandPolicy({ cwd: root, shellExecutable: '/bin/bash' });
      const env = { PATH: `${bin}:/usr/bin:/bin`, KITE_OFFICE_CLI: path };
      const plan = async (command: string, candidateEnv = env, verified = true) => {
        const c = await policy.classify(command);
        if (c.hardDenied) return;
        return planBundledOfficeRead({
          root,
          cwd: root,
          env: candidateEnv,
          protectedPaths: [protectedPath],
          asset: () => (verified ? { path, digest: 'verified-digest' } : undefined),
          invocation: c.officeCli,
        });
      };
      const read = await plan('officecli get "local document.docx" "/body/paragraph[1]"');
      expect(read?.command).toContain('OFFICECLI_SKIP_UPDATE=1 OFFICECLI_NO_AUTO_RESIDENT=1');
      expect(read?.command).toContain('exec /usr/bin/env -i');
      expect(read?.command).toContain(file);
      expect(read?.officeCliDigest).toBe('verified-digest');
      expect(read?.officeCliInputIdentity).toBeTruthy();
      for (const command of [
        'officecli --help',
        'officecli --version',
        'officecli help xlsx',
        'officecli query "local document.docx" paragraph',
        '"$KITE_OFFICE_CLI" validate "local document.docx"',
        `"\${KITE_OFFICE_CLI}" help docx`,
        `'${path}' --version`,
      ])
        expect(await plan(command)).toBeDefined();
      for (const command of [
        './officecli --version',
        'officecli --version;',
        'officecli create output.docx',
        'officecli set "local document.docx" /body',
        'officecli view "local document.docx"',
        'officecli batch "local document.docx"',
        'officecli query "local document.docx" "paragraph[text contains x]"',
        'officecli validate "local document.docx" --json',
        'officecli get "local document.docx" /body > out.txt',
        'officecli get "local document.docx" /body && touch out',
        '"$KITE_OFFICE_CLI" validate "local document.docx" | cat',
        '"$KITE_OFFICE_CLI" validate "$(pwd)/file.docx"',
        '"$KITE_OFFICE_CLI" validate "local document.docx";',
        'A=value "$KITE_OFFICE_CLI" --version',
        'officecli validate ../external.docx',
        `officecli validate '${parent}/external.docx'`,
        'officecli validate alias.docx',
        'officecli validate hardlink.docx',
        'officecli validate .private.docx',
        'officecli validate protected-documents/private.docx',
        'officecli get "local document.docx" /body/../../outside',
      ])
        expect(await plan(command), command).toBeUndefined();
      expect(
        await plan('officecli --version', { ...env, PATH: `${root}:${env.PATH}` }),
      ).toBeUndefined();
      expect(
        await plan('"$KITE_OFFICE_CLI" --version', {
          ...env,
          KITE_OFFICE_CLI: join(root, 'officecli'),
        }),
      ).toBeUndefined();
      expect(await plan('officecli --version', env, false)).toBeUndefined();
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  },
);

test('Windows OfficeCLI adapter pins argv, scratch config, and no inherited environment', () => {
  const input = {
    path: "C:\\Program Files\\Kite's package\\officecli.exe",
    digest: 'verified-digest',
    argv: ['get', "D:\\A Different Folder\\customer's notes.docx", '/body/para[1]'],
  };
  const temp = 'D:\\kite-owned-scratch';
  const sys = 'C:\\Windows\\System32';
  const ps = windowsBundledOfficeLaunch(input, 'powershell', temp, sys);
  expect(ps.command).toContain(
    "$kiteOfficeStart.FileName = 'C:\\Program Files\\Kite''s package\\officecli.exe'",
  );
  expect(ps.command).toContain(`"D:\\A Different Folder\\customer''s notes.docx" "/body/para[1]"`);
  expect(ps.command).toContain('$kiteOfficeStart.UseShellExecute = $false');
  expect(ps.command).toContain('$kiteOfficeProcess.WaitForExit()');
  expect(ps.command).toEndWith('exit $kiteOfficeProcess.ExitCode');
  expect(ps.env).toMatchObject({
    HOME: temp,
    USERPROFILE: temp,
    APPDATA: temp,
    LOCALAPPDATA: temp,
    TMPDIR: temp,
    OFFICECLI_SKIP_UPDATE: '1',
    OFFICECLI_NO_AUTO_RESIDENT: '1',
    PATH: sys,
    SystemRoot: 'C:\\Windows',
  });
  expect(ps.env).not.toHaveProperty('KITE_OFFICE_CLI');
  expect(ps.env).not.toHaveProperty('PSModulePath');
  const bash = windowsBundledOfficeLaunch(input, 'bash', temp, sys, 'C:\\Kite Runtime\\usr\\bin');
  expect(bash.command).toContain("exec 'C:/Program Files/Kite'\\''s package/officecli.exe' 'get'");
  expect(bash.command).toContain(
    "'D:\\A Different Folder\\customer'\\''s notes.docx' '/body/para[1]'",
  );
  expect(bash.env).toMatchObject({
    PATH: 'C:\\Windows\\System32;C:\\Kite Runtime\\usr\\bin',
    TMPDIR: 'D:/kite-owned-scratch',
    MSYS2_ARG_CONV_EXCL: '*',
    MSYS2_ENV_CONV_EXCL: '*',
  });
});

test.skipIf(process.platform !== 'win32')(
  'Windows OfficeCLI PowerShell parser and local files obey the shared proof',
  async () => {
    const parent = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-office-proof-')));
    try {
      const root = join(parent, 'workspace');
      const bin = join(parent, 'package');
      const path = join(bin, 'officecli.exe');
      mkdirSync(root);
      const file = join(root, 'local document.docx');
      writeFileSync(file, 'input');
      const ps = await discoverWindowsPowerShell();
      const policy = await createShellCommandPolicy({
        cwd: root,
        shellExecutable: ps.executable.canonical,
        powerShell: ps,
      });
      const env = { PATH: `${bin};C:\\Windows\\System32`, KITE_OFFICE_CLI: path };
      const plan = async (command: string) => {
        const c = await policy.classify(command);
        if (c.hardDenied) return;
        return planBundledOfficeRead({
          windows: true,
          root,
          cwd: root,
          env,
          protectedPaths: [],
          asset: () => ({ path, digest: 'verified-digest' }),
          invocation: c.officeCli,
        });
      };
      expect(
        (await plan("officecli.exe get 'local document.docx' '/body'"))?.officeCli?.argv,
      ).toEqual(['get', file, '/body']);
      expect(
        (await plan("& $env:KITE_OFFICE_CLI validate 'local document.docx'"))?.officeCli?.argv,
      ).toEqual(['validate', file]);
      expect((await plan(`& '${path.replaceAll("'", "''")}' --version`))?.officeCli?.argv).toEqual([
        '--version',
      ]);
      for (const command of [
        "officecli.exe get 'local document.docx' '/body' | Out-Null",
        "officecli.exe get 'local document.docx' '/body' > out",
        "officecli.exe get 'local document.docx' '/body';",
        'officecli.exe get "$(Get-Location)\\local document.docx" /body',
        "officecli.exe validate '..\\outside.docx'",
        "officecli.exe validate 'C:relative.docx'",
        "officecli.exe validate 'file:stream.docx'",
        "officecli.exe validate 'NUL.docx'",
        "officecli.exe validate '\\\\server\\share\\external.docx'",
        'officecli.exe create new.docx',
      ])
        expect(await plan(command), command).toBeUndefined();
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  },
  30000,
);

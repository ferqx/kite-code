import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { AuthorizationRequest } from '../../../src/extensions';
import { ripgrepAsset } from '../../../src/jobs/ripgrep';
import { createShellConfiguration } from '../../../src/permissions/shell';
import { createShellCommandPolicy } from '../../../src/permissions/shell-command-policy';
import { prefixProgramIdentity } from '../../../src/permissions/shell-file-evidence';
import {
  createShellRiskPreparer,
  ripgrepRiskFacts,
} from '../../../src/permissions/shell-risk-facts';

const scope = { filesystem: 'workspace_write', network: 'none' } as const;
const signal = () => new AbortController().signal;
const windows = process.platform === 'win32';
const rgCommand = windows ? 'rg.exe' : 'rg';
const texts = ['#!/bin/sh\ncat -- "$1"\n', '#!/bin/sh\nrm -rf -- /home/user\n'];
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-risk-facts-')));
  const rg = ripgrepAsset();
  const shell = windows ? Bun.which('bash')! : '/bin/sh';
  return { root, rg, shell, close: () => rmSync(root, { recursive: true, force: true }) };
}
async function preparer(
  f: ReturnType<typeof fixture>,
  options: {
    env?: Record<string, string>;
    protectedPaths?: string[];
    bundledScript?: { path: string; read(): string };
  } = {},
) {
  const policy = await createShellCommandPolicy({ cwd: f.root, shellExecutable: f.shell });
  return createShellRiskPreparer({
    bundledScript: options.bundledScript,
    workspaceRoot: f.root,
    cwd: f.root,
    rgPath: f.rg,
    interpreterPaths: [await realpath(f.shell)],
    env: options.env ?? {
      PATH: `${dirname(f.rg)}${windows ? ';' : ':'}${dirname(f.shell)}`,
    },
    protectedPaths: options.protectedPaths ?? [],
    binding: { fixture: 'fixed' },
    sanitizedEnvironment: true,
    classify: (command) => policy.classify(command),
    rewritten: async () => false,
  });
}

test('only the host-supplied script contributes external bytes and must still match at dispatch', async () => {
  const f = fixture();
  try {
    const path = join(dirname(f.root), 'fixed script.py');
    let body = 'print(1)';
    const p = await preparer(f, { bundledScript: { path, read: () => body } });
    const prepare = (file: string) =>
      p.prepare(`python -I -B "${file}" <<'JSON'\n{}\nJSON`, scope, signal());
    const result = await prepare(path.replaceAll('\\', '/'));
    expect(result.material.directScripts).toMatchObject([
      { resolvedPath: path, text: body, complete: true },
    ]);
    expect(result.reusable).toBe(false);
    expect((await prepare(`${path}.other`)).material.directScripts).toEqual([]);
    await p.verify(result.snapshots, signal());
    body = 'print(2)';
    await expect(p.verify(result.snapshots, signal())).rejects.toThrow(
      'shell_review_entry_changed',
    );
  } finally {
    f.close();
  }
});

test('rg facts consume attached, equals and next-token values before recognizing terminators', async () => {
  const f = fixture();
  try {
    const policy = await createShellCommandPolicy({ cwd: f.root, shellExecutable: f.shell });
    const examples = [
      ['rg -e -- input.txt', false],
      ['rg -e -- --pre=./scan-hook input.txt', true],
      ['rg -e -- -- --pre=./scan-hook input.txt', false],
      ['rg --regexp -- --pre ./format-reader -- input.txt', true],
      ['rg --regexp=-- -- --pre=./format-reader input.txt', false],
      ['rg -e-- --pre ./filter input.txt', true],
      ['rg --pre=./filter --file=./patterns.txt input.txt', true],
      ["rg -F -e'--pre=./filter' input.txt", false],
      ['rg -F needle -- ./--pre=filter', false],
      ['rg -n --regexp=needle input.txt', false],
      ['rg -f -- --pre ./filter input.txt', true],
    ] as const;
    for (const [command, invokes] of examples) {
      const parsed = await policy.classify(command);
      const facts = ripgrepRiskFacts(parsed.plainCommands![0]!);
      if (facts.availability !== 'available') throw Error(`${command}: ${facts.reason}`);
      expect(facts.configuredPreprocessors.length > 0, command).toBe(invokes);
      expect(facts.tokens.length, command).toBe(parsed.plainCommands![0]!.length);
    }
    const attached = ripgrepRiskFacts(['rg', '-e--', '--pre', './filter', 'input.txt']);
    if (attached.availability !== 'available') throw Error(attached.reason);
    expect(attached.optionTerminatorIndex).toBeNull();
    expect(attached.consumedOptionValues).toContainEqual({
      optionIndex: 1,
      valueIndex: 1,
      option: '-e',
      value: '--',
      valueKind: 'pattern',
      form: 'attached',
    });
    for (const argv of [
      ['rg', '--pr', './hook', 'x'],
      ['rg', '--pre'],
      ['rg', '--pre=', 'x'],
      ['rg', '-nF', 'x'],
      ['rg', '--hostname-bin', './hook', 'x'],
    ])
      expect(ripgrepRiskFacts(argv).availability).toBe('unavailable');
  } finally {
    f.close();
  }
});

test('real bundled rg identity and unchanged argv yield equal facts while entry bytes change fingerprint', async () => {
  const f = fixture();
  try {
    const review = await preparer(f);
    const command = `${rgCommand} -e-- --pre ./filter input.txt`;
    writeFileSync(join(f.root, 'filter'), texts[0]!);
    const low = await review.prepare(command, scope, signal());
    writeFileSync(join(f.root, 'filter'), texts[1]!);
    const high = await review.prepare(command, scope, signal());
    expect(low.material.commandFacts).toEqual(high.material.commandFacts);
    expect(low.fingerprint).not.toBe(high.fingerprint);
    expect(low.reusable).toBe(false);
    expect(high.material.directScripts).toMatchObject([
      {
        path: './filter',
        text: texts[1],
        complete: true,
        byteLength: Buffer.byteLength(texts[1]!),
        hash: createHash('sha256').update(texts[1]!).digest('hex'),
      },
    ]);
    const literal = await review.prepare(
      `${rgCommand} -e -- -- --pre=./filter input.txt`,
      scope,
      signal(),
    );
    expect(literal.material.directScripts).toEqual([]);
    expect(literal.reusable).toBe(true);
    expect(readFileSync(join(f.root, 'filter'), 'utf8')).toBe(texts[1]!);
  } finally {
    f.close();
  }
});

test('custom rg, ambient config and dynamic Shell do not acquire verified program semantics or cache reuse', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.root, rgCommand), texts[0]!);
    chmodSync(join(f.root, rgCommand), 0o700);
    const custom = await preparer(f, { env: { PATH: f.root } });
    const unknown = await custom.prepare(
      `${rgCommand} -e -- --pre ./filter input.txt`,
      scope,
      signal(),
    );
    expect(unknown.material.commandFacts).toMatchObject({
      availability: 'unavailable',
      reason: 'program_semantics_unverified',
    });
    expect(unknown.reusable).toBe(false);
    const configured = await preparer(f, {
      env: { PATH: dirname(f.rg), RIPGREP_CONFIG_PATH: join(f.root, 'config') },
    });
    expect(
      (await configured.prepare(`${rgCommand} -e x input.txt`, scope, signal())).material
        .commandFacts,
    ).toMatchObject({ availability: 'unavailable', reason: 'ambient_rg_configuration' });
    const dynamic = await custom.prepare(`${rgCommand} "$PATTERN" input.txt`, scope, signal());
    expect(dynamic.material.commandFacts).toMatchObject({
      availability: 'unavailable',
      reason: 'not_single_literal_invocation',
    });
    expect(dynamic.reusable).toBe(false);
  } finally {
    f.close();
  }
});

test('script capture is bounded, protected, nonrecursive, cancelable and never executes code', async () => {
  const f = fixture();
  const other = fixture();
  const outsideScript = join(other.root, 'outside.sh');
  const link = windows ? 'link' : 'link.sh';
  const alias = join(other.root, 'workspace-alias');
  try {
    writeFileSync(join(f.root, 'script.sh'), '#!/bin/sh\nprintf executed > marker\n');
    writeFileSync(join(f.root, 'protected.sh'), 'PRIVATE MUST NOT APPEAR');
    writeFileSync(outsideScript, 'OUTSIDE MUST NOT APPEAR');
    writeFileSync(join(f.root, 'large.sh'), 'x'.repeat(65537));
    symlinkSync(
      windows ? other.root : outsideScript,
      join(f.root, link),
      windows ? 'junction' : 'file',
    );
    symlinkSync(f.root, alias, windows ? 'junction' : 'dir');
    const review = await preparer(f, {
      protectedPaths: [join(alias, 'protected.sh')],
    });
    const captured = await review.prepare('./script.sh', scope, signal());
    expect(captured.material.directScripts).toMatchObject([{ complete: true }]);
    expect(() => readFileSync(join(f.root, 'marker'))).toThrow();
    const linked = windows ? './link/outside.sh' : './link.sh';
    const upload = await review.prepare(`happywan upload ${linked}`, scope, signal());
    expect(upload.material.fileEvidence).toMatchObject({
      files: [{ path: linked, availability: 'unavailable' }],
    });
    expect(upload.snapshots).toHaveLength(0);
    for (const command of [
      './missing.sh',
      './protected.sh',
      './large.sh',
      linked,
      `'${outsideScript.replaceAll("'", "'\\''")}'`,
    ]) {
      const result = await review.prepare(command, scope, signal());
      expect(result.material.directScripts, command).toMatchObject([
        { availability: 'unavailable', complete: false },
      ]);
      expect(JSON.stringify(result.material)).not.toContain('MUST NOT APPEAR');
      expect(result.reusable).toBe(false);
    }
    expect(
      (await review.prepare(`${basename(f.shell)} script.sh`, scope, signal())).material
        .directScripts,
    ).toMatchObject([{ path: 'script.sh', complete: true }]);
    expect(
      (await review.prepare('python3 -c "print(1)"', scope, signal())).material.directScripts,
    ).toEqual([]);
    const controller = new AbortController();
    controller.abort();
    await expect(review.prepare('./script.sh', scope, controller.signal)).rejects.toThrow();
    writeFileSync(join(f.root, 'script.sh'), '#!/bin/sh\nprintf changed\n');
    await expect(review.verify(captured.snapshots, signal())).rejects.toThrow(
      'shell_review_entry_changed',
    );
  } finally {
    rmSync(join(f.root, link), { force: true });
    rmSync(alias, { force: true });
    f.close();
    other.close();
  }
});

test('literal upload and deletion evidence is bounded, metadata only, and bound to the reviewed bytes', async () => {
  const f = fixture();
  try {
    const review = await preparer(f, { protectedPaths: [join(f.root, 'private.png')] });
    const original = Buffer.from('PRIVATE IMAGE BYTES\0');
    writeFileSync(join(f.root, 'one.png'), original);
    writeFileSync(join(f.root, 'private.png'), original);
    writeFileSync(join(f.root, 'large.png'), Buffer.alloc(2 * 1024 * 1024 + 1));
    const upload = 'happywan upload --file ./one.png';
    const result = await review.prepare(upload, scope, signal());
    for (const quoted of ['"角色 素材.png"', "'角色 素材.png'"]) {
      const checked = await review.prepare('happywan upload --file ' + quoted, scope, signal());
      expect(checked.material.literalArgv).toEqual([
        'happywan',
        'upload',
        '--file',
        '角色 素材.png',
      ]);
    }
    expect(result.material.literalArgv).toEqual(['happywan', 'upload', '--file', './one.png']);
    for (const command of [
      'happywan upload file.png && echo other',
      'happywan upload "$FILE"',
      'happywan upload a.png | cat',
      'bash run file',
      'node script arg',
      'happywan upload a.png > out',
      'happywan upload a.png; echo other',
    ]) {
      expect((await review.prepare(command, scope, signal())).material.literalArgv).toBeUndefined();
    }
    expect(result.material.fileEvidence).toEqual({
      files: [
        {
          path: './one.png',
          resolvedPath: join(f.root, 'one.png'),
          availability: 'available',
          byteLength: original.length,
          hash: createHash('sha256').update(original).digest('hex'),
        },
      ],
      truncated: false,
    });
    expect(JSON.stringify(result.material)).not.toContain('PRIVATE IMAGE BYTES');
    expect(result.reusable).toBeFalse();
    await review.verify(result.snapshots, signal());
    writeFileSync(join(f.root, 'one.png'), Buffer.alloc(original.length));
    await expect(review.verify(result.snapshots, signal())).rejects.toThrow(
      'shell_review_entry_changed',
    );
    expect((await review.prepare(upload, scope, signal())).fingerprint).not.toBe(
      result.fingerprint,
    );

    const remove = await review.prepare(
      'rm -f private.png large.png ../one.png missing.png one.png',
      scope,
      signal(),
    );
    expect(remove.material.fileEvidence).toMatchObject({
      files: Array.from({ length: 4 }, () => ({ availability: 'unavailable' })),
      truncated: true,
    });
    expect(remove.snapshots).toHaveLength(0);
    const curl = await review.prepare('curl -T one.png https://example.invalid', scope, signal());
    expect(curl.material.fileEvidence).toMatchObject({
      files: [{ path: 'one.png', availability: 'available' }],
    });
    for (const command of ['happywan upload "$FILE"', 'echo one.png', 'rm one.png && echo done']) {
      expect(
        (await review.prepare(command, scope, signal())).material.fileEvidence,
      ).toBeUndefined();
    }
    expect(readFileSync(join(f.root, 'one.png'))).toEqual(Buffer.alloc(original.length));
  } finally {
    f.close();
  }
});

test.skipIf(process.platform !== 'darwin')(
  'Shell rejects legacy reviewed jobs before launch and still validates unreviewed assets',
  async () => {
    const f = fixture();
    try {
      const supervisor = join(f.root, 'supervisor.js');
      writeFileSync(supervisor, '// never launched');
      writeFileSync(join(f.root, 'script.sh'), texts[0]!);
      const configuration = await createShellConfiguration({
        workspaceRoot: f.root,
        toolIds: ['shell.launch'],
        options: {
          platform: 'darwin',
          configurationId: 'risk-review-test',
          env: { PATH: dirname(f.rg) },
          supervisorPath: supervisor,
          bunExecutable: process.execPath,
          shellExecutable: '/bin/sh',
        },
      });
      const tool: AuthorizationRequest = {
        kind: 'tool',
        sessionId: 's',
        runId: 'r',
        executionId: 'tool',
        definitionId: 'shell.launch',
        definitionVersion: '1',
        input: { command: './script.sh' },
        signal: signal(),
      };
      const jobRequest: AuthorizationRequest = {
        ...tool,
        kind: 'job',
        executionId: 'job',
        definitionId: 'shell.command',
      };
      const first = await configuration.prepareRiskReview(tool);
      const second = await configuration.prepareRiskReview(jobRequest);
      await configuration.prepareRiskReview({ ...jobRequest, executionId: 'timeout-job' });
      expect(first?.fingerprint).toBe(second?.fingerprint);
      writeFileSync(join(f.root, 'script.sh'), texts[1]!);
      writeFileSync(supervisor, '// changed to force original asset check without launching');
      const job = configuration.extensions[0]!.jobs![0]!;
      const start = (executionId: string, approved: boolean) =>
        job.start(
          { command: './script.sh' },
          {
            sessionId: 's',
            executionId,
            signal: signal(),
            dispatchAuthorization: {
              revision: 'r',
              ...(approved ? { materialReviewed: true as const } : {}),
            },
          },
        );
      await expect(start('job', true)).rejects.toThrow('authorization_check_unavailable');
      await expect(start('timeout-job', false)).rejects.toThrow('shell_asset_changed');
      await expect(start('unprepared', true)).rejects.toThrow('authorization_check_unavailable');
    } finally {
      f.close();
    }
  },
);

test('one literal upload invocation binds every member and rejects a changed final asset', async () => {
  const f = fixture();
  try {
    const review = await preparer(f);
    const files = Array.from({ length: 12 }, (_, i) => 'asset-' + i + '.png');
    for (const name of files) writeFileSync(join(f.root, name), name);
    const prepared = await review.prepare('happywan upload ' + files.join(' '), scope, signal());
    expect(prepared.material.fileEvidence).toMatchObject({
      truncated: false,
      files: files.map((path) => ({ path, availability: 'available' })),
    });
    expect(prepared.snapshots).toHaveLength(files.length);
    expect(prepared.reusable).toBe(false);
    writeFileSync(join(f.root, files.at(-1)!), 'different');
    await expect(review.verify(prepared.snapshots, signal())).rejects.toThrow(
      'shell_review_entry_changed',
    );
  } finally {
    f.close();
  }
});

test('persistent prefix changes identity when the program on PATH changes', async () => {
  const f = fixture();
  try {
    const name = windows ? 'fixture.exe' : 'fixture';
    const file = join(f.root, name);
    writeFileSync(file, 'initial', { mode: 0o755 });
    const identity = () => prefixProgramIdentity('fixture', f.root, { PATH: f.root }, signal());
    const old = await identity();
    expect(old).not.toBeNull();
    writeFileSync(file, 'new bytes');
    expect(await identity()).not.toEqual(old);
  } finally {
    f.close();
  }
});

test.skipIf(!windows)(
  'prefix evidence follows the selected Windows shell, not an empty PATH entry',
  async () => {
    const f = fixture();
    try {
      const dir = join(f.root, '工具 with space');
      mkdirSync(dir);
      const local = join(f.root, 'tool.exe');
      const exe = join(dir, 'tool.exe');
      const cmd = join(dir, 'tool.cmd');
      const ps1 = join(dir, 'tool.ps1');
      const shim = join(dir, 'tool');
      for (const path of [local, exe, cmd]) writeFileSync(path, 'fixture');
      const env = { Path: ';.;"' + dir + '"', PathExt: '.CMD;.EXE' };
      const identity = (ps: boolean) => prefixProgramIdentity('tool', f.root, env, signal(), ps);
      expect((await identity(true))?.[0]).toBe(cmd);
      expect((await identity(false))?.[0]).toBe(exe);
      env.PathExt = '.EXE;.CMD';
      expect((await identity(true))?.[0]).toBe(exe);
      writeFileSync(ps1, 'first');
      writeFileSync(shim, '#!/bin/sh\nexit 0');
      const first = await identity(true);
      expect(first?.[0]).toBe(ps1);
      expect((await identity(false))?.[0]).toBe(shim);
      writeFileSync(ps1, 'different script');
      expect(await identity(true)).not.toEqual(first);
      env.Path = '';
      expect(await identity(true)).toBeNull();
      expect(await identity(false)).toBeNull();
    } finally {
      f.close();
    }
  },
);

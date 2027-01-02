import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { type JobDefinition, JobStartError } from '../../../src/extensions';
import { createShellCommandPolicy } from '../../../src/permissions/shell-command-policy';
import { readOnlyRipgrepPaths } from '../../../src/permissions/shell-search';
import { windowsReadSequence } from '../../../src/permissions/windows-read-pair';
import {
  createReadPlanner,
  windowsQuery,
  windowsReadSteps,
  workspaceShellRead,
} from '../../../src/permissions/workspace-shell-read';

test.skipIf(process.platform !== 'win32')(
  'Windows Bash permits only independently verified status and search steps in a Git read pair',
  async () => {
    const root = realpathSync.native(temporaryDirectory('kite-git-read-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: root });
      const shell = join(root, 'bash.exe');
      const git = { path: join(root, 'git.exe'), digest: 'a'.repeat(64) };
      const policy = await createShellCommandPolicy({
        cwd: root,
        shellExecutable: shell,
        windowsRead: { gitAvailable: true },
      });
      const plan = createReadPlanner({ root, shell, rgPath: join(root, 'rg.exe') }, git);
      const read = async (source: string) =>
        plan(source, await policy.classify(source), root, {
          filesystem: 'workspace_write',
          network: 'none',
        });
      const queries = [
        'git status --short --branch',
        'git worktree list --porcelain',
        'git log -5 --oneline',
      ];
      for (const query of queries) expect((await read(query))?.git).toEqual(git);
      expect((await read(queries.join(' && ')))?.steps).toHaveLength(3);
      expect((await read('git.exe status; pwd'))?.steps).toHaveLength(2);
      expect(await read('git status || git branch')).toBeUndefined();
      expect(await read('git status | head -1')).toBeUndefined();
      expect(await read('pwd && pwd')).toBeDefined();
      writeFileSync(join(root, 'package.json'), '{}');
      for (const pattern of ['.env', '--follow', '-L', '--ignore-file=other', '[']) {
        expect(await read("rg -e '" + pattern + "' package.json"), pattern).toBeDefined();
      }
      expect(await read('rg -f .env package.json')).toBeUndefined();
      const rg = 'rg -n -C 1 "release:windows-setup" package.json';
      for (const suffix of [' >/dev/null', ' > /dev/null', ' 1>/dev/null']) {
        const plan = await read(rg + suffix);
        expect(plan?.command).toEndWith(' >/dev/null');
        expect(plan?.usesRipgrep).toBe(true);
      }
      for (const suffix of [
        ' >log',
        ' >>/dev/null',
        ' >/dev/null >log',
        ' >"$OUT"',
        ' >/dev/null; pwd',
        ' 2>/dev/null',
      ])
        expect(await read(rg + suffix)).toBeUndefined();
      expect(await read('rg --pre=echo needle package.json >/dev/null')).toBeUndefined();
      expect(await read('rg needle ../outside >/dev/null')).toBeUndefined();
      mkdirSync(join(root, 'scripts'));
      for (const op of [';', '&&'] as const) {
        const pair = await read(
          'git status --short ' + op + ' rg -n "windows-setup|native_build" scripts',
        );
        expect(pair?.steps?.[1]?.operator).toBe(op);
        expect(pair?.steps?.[0]?.command).toContain('git.exe');
        expect(pair?.steps?.[1]?.command).toContain('rg.exe');
      }
      for (const command of [
        'git status; rg -n needle ../outside',
        'git status; rg --pre=echo needle scripts',
        'git status; rg needle scripts; git add .',
        'git status; rg needle scripts > log',
        'git status; rg "$(pwd)" scripts',
        'git reset --hard; rg needle scripts',
        'git status | rg needle scripts',
      ])
        expect(await read(command)).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === 'win32')(
  'only complete literal queries bound to the selected checkout can skip review',
  async () => {
    const tmp = realpathSync(temporaryDirectory('kite-query-')),
      root = join(tmp, 'project');
    try {
      mkdirSync(root);
      const shell = '/bin/sh';
      const policy = await createShellCommandPolicy({ cwd: root, shellExecutable: shell });
      const ctx = {
        root,
        cwd: root,
        shell,
        git: '/usr/bin/git',
      };
      const plan = async (cmd: string, cwd = root) =>
        workspaceShellRead(
          { ...ctx, cwd },
          (await policy.classify(cmd, undefined, cwd)).readExpression,
        );
      const gitReads =
        'GIT_OPTIONAL_LOCKS=0 git status --short --branch; GIT_OPTIONAL_LOCKS=0 git log -5 --oneline --decorate';
      if (process.platform === 'darwin') expect(await plan(gitReads)).toContain('--git-dir=.git');
      execFileSync('git', ['init', '-q'], { cwd: root });
      expect(await plan(gitReads)).toContain('--no-optional-locks');
      expect(await plan('GIT_DIR=../outside git status')).toBeUndefined();
      for (const file of ['AGENTS.md', 'a.txt', 'b.txt', 'a b.txt', '.env', 'private', 'key.pem'])
        writeFileSync(join(root, file), 'marker\n');
      writeFileSync(join(tmp, 'outside'), 'external');
      symlinkSync(join(tmp, 'outside'), join(root, 'link'));
      for (const cmd of [
        "awk 'NR >= 1 && NR <= 2 {print $0}' a.txt",
        "awk 'END { print NR }' a.txt",
        "find . -maxdepth 3 -type f \\( -iname 'a*' -o -iname 'b*' \\) -print | sort",
        `awk 'BEGIN { n=0 } !/^row [0-9]$/ { printf "%d:%s\\n", NR, $0; n++ } END { printf "errors=%d rows=%d\\n", n, NR }' a.txt`,
        'pwd && cat AGENTS.md',
        'cat "a b.txt"',
        'cat a.txt b.txt | head -100',
        'ls -la; wc -l a.txt',
        'grep marker a.txt || tail -n 2 b.txt',
        'grep -e marker a.txt b.txt',
        'stat a.txt',
        'file a.txt',
        'find . -name "*.txt"',
        "sed -n '1,120p' a.txt",
        'sort a.txt | uniq | cut -c 1',
        'diff a.txt b.txt',
        'pwd && git status --short --branch && rg --files -g "*.md" | head -100',
        'git branch --show-current && cat a.txt b.txt',
        'git branch --list',
        'git log --oneline -10',
        'git diff --stat',
        'git diff --cached',
        'git show HEAD:a.txt',
        'git rev-parse HEAD',
        'git ls-files',
        'git worktree list',
        'pwd && ls;',
        "printf 'header\nnext line'; git status --short;",
        'test -f private',
        'test -d . && test -f a.txt || echo absent',
      ])
        expect(await plan(cmd), cmd).toBeDefined();
      const report = String.raw`printf '\n--- status ---\n'
test -d . && test -f a.txt && printf '%s\n' 'ready'
test -e absent || echo missing
git status --short --branch && printf '\n--- worktrees ---\n' && git worktree list --porcelain`;
      const verified = await plan(report);
      expect(verified).toBeDefined();
      const run = (source: string) =>
        execFileSync(shell, ['-c', source], {
          cwd: root,
          encoding: 'utf8',
          env: { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
        });
      expect(run(verified!)).toBe(run(report));
      const countMatches = String.raw`awk 'BEGIN { found=0 } /^mark/ { printf "line %d: %s\n", NR, $0; found++ } END { printf "%d of %d\n", found, NR }' a.txt b.txt`;
      expect(run((await plan(countMatches))!)).toBe('line 1: marker\nline 2: marker\n2 of 2\n');
      expect(
        await plan(countMatches.replace('found++', 'found++; print > "copy"')),
      ).toBeUndefined();
      expect(await plan(countMatches.replace('a.txt b.txt', 'a.txt link'))).toBeUndefined();
      const read = createReadPlanner(ctx);
      const discard = async (src: string) =>
        read(src, await policy.classify(src), root, {
          filesystem: 'workspace_write',
          network: 'none',
        });
      for (const src of [
        'cat a.txt >/dev/null',
        'git -C . status --short 1> /dev/null',
        'git clean -nd -- a.txt >/dev/null',
      ]) {
        const planned = await discard(src);
        expect(planned?.command, src).toEndWith(' >/dev/null');
        expect(run(planned!.command)).toBe('');
      }
      for (const src of [
        'cat a.txt 2>/dev/null',
        'cat .env >/dev/null',
        'cat link >/dev/null',
        'cat a.txt >/dev/null > b.txt',
        'cat a.txt >/dev/null; rm b.txt',
        'rm a.txt >/dev/null',
        'git clean -fd -- a.txt >/dev/null',
      ])
        expect(await discard(src), src).toBeUndefined();
      expect(run((await plan("echo '第一行'\n\ncat a.txt | head -1"))!)).toBe('第一行\nmarker\n');
      const hidden = await plan('rg --hidden -g "*.txt" marker .');
      expect(hidden).toContain('--hidden');
      expect(hidden).not.toContain('--iglob=!');
      const command = await plan("pwd && cat 'a b.txt' | head -1; grep absent a.txt || cat b.txt");
      expect(
        execFileSync(shell, ['-c', command!], { cwd: root, encoding: 'utf8', env: { PATH: root } }),
      ).toBe(root + '\nmarker\nmarker\n');
      for (const cmd of [
        "awk '{print > out}' a.txt",
        "awk '{system($0)}' a.txt",
        "awk '{print}' link",
        "awk '{print}' -f a.txt",
        "awk '{print}' ../outside",
        "awk '{print}' x=1",
        'grep ../outside -e marker',
        'grep link -e marker',
        'grep a.txt -e ../outside',
        'cut a.txt -d ../outside',
        'diff . a.txt',
        'cat ../outside',
        'cat link',
        'cat .env',
        'cat key.pem',
        'cat a.txt > b.txt',
        'pwd; touch a.txt',
        'ls && git add a.txt',
        'cat a.txt || rm a.txt',
        'cat a.txt | sh',
        'echo "$(pwd)"',
        'echo -e data',
        'printf -v value data',
        "printf '%99999999s' x",
        "printf '%b' text",
        "printf '\\033' ",
        'printf "%s" "$HOME"',
        'printf title > out',
        'printf ok | sh',
        'printf ok\ncat .env',
        'pwd\ntouch file',
        'pwd\ncat ../outside',
        'test -f .env',
        'test -e .env.local',
        'test -e ../absent',
        'test -e link',
        'test -f a.txt -o -f b.txt',
        'test -f a.txt && rm a.txt',
        'cat "$HOME/key"',
        'sed -i s/a/b/ a.txt',
        'sed -n "1w b.txt" a.txt',
        'find . -delete',
        'find . -exec echo {} \\;',
        'rg --pre helper marker .',
        'rg -L marker .',
        'grep -rn marker .',
        'rg --files ../',
        'rg --files | head -1 > b.txt',
        'sort -o b.txt a.txt',
        'uniq a.txt b.txt',
        'git status && git commit -m update',
        'git branch new',
        'git diff --output=b.txt',
        'git diff --ext-diff',
        'git -c core.fsmonitor=helper status',
        'git show HEAD:.env',
        'git worktree remove other',
        'git worktree list --expire now',
        'git rev-parse --local-env-vars',
        'cat .git/config',
        'cat /etc/passwd',
        'cat a.txt &',
        'echo title & pwd',
        'test -e absent; echo blocked > out;',
        'echo title\nif test -f a.txt; then rm a.txt; fi',
        'ls |& head -1',
      ])
        expect(await plan(cmd), cmd).toBeUndefined();
      expect(await plan('pwd', tmp)).toBeUndefined();
      writeFileSync(join(root, '.git/config'), '[filter "custom"]\nclean = custom\n');
      expect(await plan('git status')).toBeUndefined();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'only SHA-256 checksums and ZIP listings for verified local files enter the read classifier',
  async () => {
    const tmp = realpathSync(temporaryDirectory('kite-literal-archive-queries-'));
    const root = join(tmp, 'project');
    const shell = '/bin/sh';
    try {
      mkdirSync(root);
      writeFileSync(join(root, 'text with spaces.txt'), 'sample text');
      writeFileSync(join(root, '.env'), 'protected fixture');
      writeFileSync(join(root, 'private.txt'), 'ordinary fixture');
      const zip = Buffer.from(
        'UEsDBBQAAAAAABG3k11H3dx5AgAAAAIAAAAIAAAAaXRlbS50eHRva1BLAQIUAxQAAAAAABG3k11H3dx5AgAAAAIAAAAIAAAAAAAAAAAAAACAAQAAAABpdGVtLnR4dFBLBQYAAAAAAQABADYAAAAoAAAAAAA=',
        'base64',
      );
      writeFileSync(join(root, 'sample.zip'), zip);
      writeFileSync(join(root, 'wild[1].zip'), zip);
      writeFileSync(join(tmp, 'outside.zip'), zip);
      symlinkSync(join(tmp, 'outside.zip'), join(root, 'external.zip'));
      symlinkSync(join(root, 'sample.zip'), join(root, 'local-link.zip'));
      linkSync(join(tmp, 'outside.zip'), join(root, 'hardlink.zip'));

      const ctx = {
        root,
        cwd: root,
        shell,
        runtime: process.execPath,
      };
      const policy = await createShellCommandPolicy({ cwd: root, shellExecutable: shell });
      const plan = async (cmd: string) =>
        workspaceShellRead(ctx, (await policy.classify(cmd)).readExpression);
      const hash = await plan("shasum -a 256 -- 'text with spaces.txt' sample.zip");
      const listing = await plan('unzip -l sample.zip');
      expect(await plan('shasum -a 256 private.txt')).toBeDefined();
      expect(hash).toContain('/usr/bin/shasum');
      expect(listing).toContain('/usr/bin/unzip');
      expect(await plan('unzip -l sample.zip | head -10')).toBeDefined();
      expect(await plan('shasum -a 256 sample.zip && unzip -l sample.zip')).toBeDefined();

      const run = (source: string) =>
        execFileSync(shell, ['-c', source], {
          cwd: root,
          encoding: 'utf8',
          env: { PATH: root, PERL5OPT: '-Mnot_a_real_perl_module', UNZIPOPT: '-t' },
        });
      if (process.platform === 'darwin') {
        const file = join(root, 'package.json');
        writeFileSync(file, '{"name":"kite","private":true}');
        const query =
          'node -e "const p=require(\'./package.json\'); console.log(JSON.stringify({name:p.name}))"';
        const compiled = await plan(query);
        expect(run(compiled!)).toBe('{"name":"kite"}\n');
        expect(await plan(query.replace('package', '../package'))).toBeUndefined();
        expect(await plan(query.replace('package', '.env'))).toBeUndefined();
        expect(await plan(query.replace('console', 'process.exit();console'))).toBeUndefined();
        linkSync(file, join(root, 'linked.json'));
        expect(await plan(query)).toBeUndefined();
        rmSync(file);
        symlinkSync(join(root, 'linked.json'), file);
        expect(() => run(compiled!)).toThrow();
      }
      expect(run(hash!)).toContain('text with spaces.txt');
      expect(run(listing!)).toContain('item.txt');
      expect(() => realpathSync(join(root, 'item.txt'))).toThrow();

      for (const cmd of [
        'shasum -a 1 sample.zip',
        'shasum -a 256 -c sample.zip',
        'shasum -a 256 -',
        'shasum -a 256',
        'shasum -a 256 ../outside.zip',
        'shasum -a 256 .env',
        'shasum -a 256 sample.zip > output.txt',
        'PERL5OPT=-Mexample shasum -a 256 sample.zip',
        'unzip -l external.zip',
        'unzip -l local-link.zip',
        'unzip -l hardlink.zip',
        'shasum -a 256 hardlink.zip',
        "unzip -l 'wild[1].zip'",
        'unzip -l sample.zip *.txt',
        'unzip -l sample.zip -d .',
        'unzip -t sample.zip',
        'unzip sample.zip',
        'unzip -l sample.zip && mkdir output',
      ])
        expect(await plan(cmd), cmd).toBeUndefined();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== 'win32')(
  'Windows Git Bash uses the verified runtime for the same SHA-256 and ZIP listing grammar',
  () => {
    const root = realpathSync(temporaryDirectory('kite-windows-archive-planning-'));
    const bin = join(root, 'runtime');
    const workspace = join(root, 'workspace');
    try {
      mkdirSync(bin);
      mkdirSync(workspace);
      for (const name of ['bash.exe', 'env.exe', 'sha256sum.exe', 'unzip.exe'])
        writeFileSync(join(bin, name), 'fixture identity; planning only');
      for (const name of ['a.txt', 'a.zip', 'b[1].zip'])
        writeFileSync(join(workspace, name), 'input identity');
      const ctx = {
        root: workspace,
        cwd: workspace,
        shell: join(bin, 'bash.exe'),
      };
      const plan = (...argv: string[]) => workspaceShellRead(ctx, { argv });
      expect(plan('shasum', '-a', '256', 'a.txt')).toContain('sha256sum.exe');
      expect(plan('shasum', '-a', '256', 'a.txt')).toContain("'-b'");
      expect(plan('unzip', '-l', 'a.zip')).toContain('unzip.exe');
      expect(plan('unzip', '-l', 'a.zip')).toContain('UNZIPOPT');
      expect(plan('shasum', '-a', '1', 'a.txt')).toBeUndefined();
      expect(plan('unzip', '-l', 'b[1].zip')).toBeUndefined();
      expect(plan('unzip', '-t', 'a.zip')).toBeUndefined();
      rmSync(join(bin, 'unzip.exe'));
      expect(plan('unzip', '-l', 'a.zip')).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('verified read pair orders output, short-circuits and stops on cancellation or missing dispatch', async () => {
  async function run(operator: ';' | '&&', code: number, mode = 'normal') {
    const file = realpathSync.native(import.meta.path);
    const stat = lstatSync(file, { bigint: true });
    const trace: string[] = [];
    const controller = new AbortController();
    const bindings = new Map();
    const backend: JobDefinition = {
      id: 'test',
      version: '1',
      description: 'test',
      inputSchema: { type: 'object', properties: {} },
      async start(_input, ctx) {
        const { command } = bindings.get(ctx.executionId);
        trace.push('start ' + command);
        if (command === 'json' && mode === 'startup')
          throw new JobStartError({ reference: command });
        return { reference: command };
      },
      async *observe(handle) {
        const exitCode =
          handle.reference === 'status'
            ? code
            : mode === 'startup' && handle.reference === 'json'
              ? 1
              : 0;
        yield {
          type: 'output',
          stream: 'stdout',
          content:
            handle.reference === 'json'
              ? '{"name":"kite","private":true}'
              : String(handle.reference),
        };
        yield {
          type: 'terminal',
          supervision: 'ended',
          result: {
            outcome: exitCode ? 'failed' : 'succeeded',
            content: 'done',
            details: {
              cleanupConfirmed: true,
              exitCode,
              ...(mode === 'unconfirmed' ? {} : { executionCwd: 'root' }),
            },
          },
        };
      },
      async cancel() {
        return { status: 'stopped' };
      },
      async dispose(handle) {
        trace.push('dispose ' + handle.reference);
        if (mode === 'cancel') controller.abort();
      },
    };
    const adapter = windowsReadSequence(
      backend,
      {
        command: 'pair',
        steps: [
          { command: 'status', operator: ';', git: true, usesRipgrep: false },
          { command: 'rg', operator, git: false, usesRipgrep: true },
          ...(['multi', 'startup'].includes(mode)
            ? [
                {
                  command: 'json',
                  operator: ';' as const,
                  git: false,
                  usesRipgrep: false,
                  selection: {
                    path: './package.json',
                    file,
                    device: String(stat.dev),
                    inode: String(stat.ino),
                    fields: [['name', 'name']],
                    indent: '0',
                  },
                },
              ]
            : []),
        ],
      },
      bindings,
    );
    const handle = await adapter.start(
      {},
      { executionId: 'e', sessionId: 's', signal: controller.signal },
    );
    for await (const event of adapter.observe(handle)) {
      if (event.type === 'terminal') trace.push(event.result.outcome);
      if (event.type === 'output') trace.push(event.content);
    }
    await adapter.dispose(handle);
    expect(bindings.size).toBe(0);
    return trace;
  }
  expect(await run('&&', 1, 'multi')).toEqual([
    'start status',
    'status',
    'dispose status',
    'start json',
    '{"name":"kite"}\n',
    'succeeded',
    'dispose json',
  ]);
  expect(await run('&&', 1, 'startup')).toEqual([
    'start status',
    'status',
    'dispose status',
    'start json',
    'failed',
    'dispose json',
  ]);
  const both = [
    'start status',
    'status',
    'dispose status',
    'start rg',
    'rg',
    'succeeded',
    'dispose rg',
  ];
  expect(await run(';', 1)).toEqual(both);
  expect(await run('&&', 0)).toEqual(both);
  const stopped = ['start status', 'status', 'failed', 'dispose status'];
  expect(await run('&&', 1)).toEqual(stopped);
  expect(await run(';', 1, 'unconfirmed')).toEqual(stopped);
  expect(await run(';', 0, 'cancel')).toEqual([
    'start status',
    'status',
    'dispose status',
    'cancelled',
  ]);
});

test('Windows installed Git and bundled rg receive only the approved literal arguments', () => {
  const git = 'C:/Program Files/Git/mingw64/bin/git.exe',
    rg = 'C:/Kite/rg.exe';
  const status = windowsQuery(['git', 'status', '--short'], git, rg)?.command;
  expect(status).toStartWith(
    "& 'C:/Program Files/Git/mingw64/bin/git.exe' '--no-pager' '--no-optional-locks'",
  );
  expect(status).toContain("'core.fsmonitor=false'");
  expect(status).toEndWith("'status' '--short'\nexit $LASTEXITCODE");
  const query = windowsQuery(['rg', "it's $HOME", 'input.txt'], git, rg, true)?.command;
  expect(query).toBe(
    "& 'C:/Kite/rg.exe' '--no-config' 'it''s $HOME' 'input.txt' > $null\nexit $LASTEXITCODE",
  );
  for (const args of [
    ['git', 'push'],
    ['git', '-c', 'alias.a=foo'],
    ['rg', '--pre', 'helper'],
    ['rg', 'a\u2019b'],
    ['date', '+%A'],
    ['bash', 'script.sh'],
  ])
    expect(windowsQuery(args, git, rg)).toBeUndefined();
  expect(windowsQuery(['git', 'status'], undefined, rg)).toBeUndefined();
  expect(windowsQuery(['rg', 'x'], git, undefined)).toBeUndefined();
});

test('workspace search preserves user globs and the real option terminator', () => {
  const args = ['-e', '--', '-g', '*.json', '--', 'folder'];
  expect(readOnlyRipgrepPaths(args)).toEqual(['folder']);
  expect(windowsQuery(['rg', ...args], undefined, 'rg')?.command).toBe(
    "& 'rg' '--no-config' '-e' '--' '-g' '*.json' '--' 'folder'\nexit $LASTEXITCODE",
  );
  for (const flag of ['--pre', '--follow', '-nL', '--ignore-file=outside']) {
    expect(readOnlyRipgrepPaths([flag, 'helper'])).toBeUndefined();
    expect(readOnlyRipgrepPaths(['-e', flag, 'src'])).toEqual(['src']);
  }
  expect(readOnlyRipgrepPaths(['-e.env', '-f', 'patterns', '--', 'src'])).toEqual([
    'patterns',
    'src',
  ]);
  expect(readOnlyRipgrepPaths(['-n', '[', 'src'])).toEqual(['src']);
});

test('read-only Windows output preserves the literal Bash subset and exact line endings', () => {
  const output = (...argv: string[]) => windowsQuery(argv, undefined, undefined)?.command;
  expect(output('printf', 'literal')).toBe("[Console]::Write('literal')");
  expect(output('printf', '%s\\t%%\\n', '中文')).toBe("[Console]::Write('中文\t%\n')");
  expect(output('printf', '%s', "it's $HOME")).toBe("[Console]::Write('it''s $HOME')");
  expect(output('echo', 'one', 'two')).toBe("[Console]::Write('one two\n')");
  for (const args of [
    ['printf', '-v', 'a'],
    ['printf', '%d', '1'],
    ['printf', '%s'],
    ['printf', 'extra', 'value'],
    ['printf', '\\x41'],
    ['echo', '-n', 'a'],
    ['echo', '\u2019'],
  ])
    expect(output(...args)).toBeUndefined();
});

test('Windows list planning binds every read and rejects partial sequences', () => {
  const a = { argv: ['git', 'status'] },
    b = { argv: ['rg', 'needle'] };
  const compile = (argv: readonly string[]) =>
    argv[0] === 'unknown' ? undefined : { command: argv.join(' ') };
  const list = { left: a, right: b, operator: '&&' } as const;
  expect(windowsReadSteps(list, compile)).toEqual([
    { operator: ';', command: 'git status', git: true, usesRipgrep: false },
    { operator: '&&', command: 'rg needle', git: false, usesRipgrep: true },
  ]);
  for (const operator of ['|', '||'] as const)
    expect(windowsReadSteps({ ...list, operator }, compile)).toBeUndefined();
  expect(windowsReadSteps({ ...list, right: { argv: ['unknown'] } }, compile)).toBeUndefined();
  let tree: Parameters<typeof windowsReadSteps>[0] = list;
  for (let i = 2; i < 16; i++) tree = { left: tree, right: b, operator: ';' };
  expect(windowsReadSteps(tree, compile)).toHaveLength(16);
  expect(windowsReadSteps({ operator: ';', left: tree, right: b }, compile)).toBeUndefined();
});

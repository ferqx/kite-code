import { expect, test } from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  type AuthorizationRequest,
  type JobContext,
  JobStartError,
  type ToolResult,
} from '../../../src/extensions';
import { compareInstalledShellVersions } from '../../../src/jobs/installed-shell-version';
import { ripgrepAsset } from '../../../src/jobs/ripgrep';
import {
  discoverPreferredWindowsPowerShell,
  discoverWindowsPowerShell,
  discoverWindowsPowerShell7,
} from '../../../src/jobs/windows-powershell';
import { createWindowsShellJob } from '../../../src/jobs/windows-shell';
import { createPermissionPolicy } from '../../../src/permissions';
import {
  createPowerShellCommandPolicy,
  powerShellScopeDenial,
} from '../../../src/permissions/powershell-command-policy';
import { createShellConfiguration } from '../../../src/permissions/shell';

const installedPowerShell7 =
  process.platform === 'win32' && process.arch === 'x64'
    ? await discoverWindowsPowerShell7().catch((error: unknown) => {
        if (error instanceof Error && error.message === 'windows_powershell7_unavailable')
          return undefined;
        throw error;
      })
    : undefined;

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'independent PowerShell policies reuse syntax, recompute scope and check assets before new inspections',
  async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'kite-powershell-syntax-'));
    try {
      const script = `
        import assert from 'node:assert/strict';
        import { join } from 'node:path';
        import { mkdirSync } from 'node:fs';
        import { mock } from 'bun:test';
        const owned = await import('./packages/agent/src/platform/process/windows-owned-child.ts');
        const identity = await import('./packages/agent/src/jobs/launch-identity.ts');
        let launched = 0;
        let rejectVerification = false;
        const verified = [];
        const start = owned.startWindowsOwnedChild;
        const verify = identity.verifyLaunchIdentitiesAsync;
        mock.module('./packages/agent/src/platform/process/windows-owned-child.ts', () => ({
          ...owned, startWindowsOwnedChild(...args) { launched++; return start(...args); },
        }));
        mock.module('./packages/agent/src/jobs/launch-identity.ts', () => ({
          ...identity,
          async verifyLaunchIdentitiesAsync(...args) {
            verified.push(args[0].map(fact => fact.path));
            if (rejectVerification) throw new Error('confined_launch_changed');
            return verify(...args);
          },
        }));
        const { discoverWindowsPowerShell } = await import('./packages/agent/src/jobs/windows-powershell.ts');
        const { createPowerShellCommandPolicy } = await import('./packages/agent/src/permissions/powershell-command-policy.ts');
        const shell = await discoverWindowsPowerShell();
        launched = 0;
        verified.length = 0;
        const [first, second] = ['one', 'two'].map((name) => join(process.argv.at(-1), name));
        mkdirSync(first); mkdirSync(second);
        const command = 'Set-Content -LiteralPath "' + join(first, 'sample.txt') + '" -Value ok';
        const parent = createPowerShellCommandPolicy(shell, first, 'rg.exe');
        const child = createPowerShellCommandPolicy(structuredClone(shell), second, 'rg.exe');
        assert.equal((await parent.assess(command)).outsideWrite, false);
        assert.equal((await child.assess(command)).outsideWrite, true);
        assert.deepEqual(verified, [[shell.executable.path]], 'AST inspection must not reread runtime DLLs');
        assert.equal(launched, 1, 'same installed parser and exact source require one inspection process');
        rejectVerification = true;
        assert.equal((await child.assess(command)).outsideWrite, true);
        await assert.rejects(child.assess('Get-Date'), /shell_parser_failed/);
        assert.equal(launched, 1, 'failed verification must prevent a new parser process');
      `;
      const child = Bun.spawn([process.execPath, '--eval', script, workspace], {
        cwd: resolve(import.meta.dir, '../../../../..'),
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
      });
      const [exit, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      expect(exit, stderr).toBe(0);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  },
  15000,
);

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'the PowerShell family selects the highest verified local installation',
  async () => {
    const system = await discoverWindowsPowerShell();
    const selected = await discoverPreferredWindowsPowerShell();
    const versions = [
      system.version,
      ...(installedPowerShell7 ? [installedPowerShell7.version] : []),
    ];
    expect(selected.version).toBe(versions.sort(compareInstalledShellVersions).at(-1)!);
    expect(selected.edition).toBe(selected.installation ? 'Core' : 'Desktop');
  },
  15000,
);

test.skipIf(!installedPowerShell7)(
  'installed PowerShell 7 supplies its parser and model version and runs in the original native Job',
  async () => {
    const powerShell = installedPowerShell7!;
    const root = mkdtempSync(join(tmpdir(), 'kite-pwsh-job-'));
    try {
      const workspaceRoot = join(root, 'workspace');
      const stateRoot = join(root, 'sandbox');
      const controlBase = join(root, 'control');
      for (const path of [workspaceRoot, stateRoot, controlBase]) mkdirSync(path, { mode: 0o700 });
      const assets = {
        supervisorPath: resolve(
          import.meta.dir,
          '../../../dist/platform/process/windows-shell/kite-windows-runner.exe',
        ),
        shellExecutable: powerShell.executable.canonical,
        env: { PATH: powerShell.systemDirectory, USERPROFILE: root },
      };
      const windows = { kind: 'powershell' as const, stateRoot, powerShell };
      const config = await createShellConfiguration({
        workspaceRoot,
        toolIds: ['shell.execute'],
        options: {
          ...assets,
          windows,
          platform: 'win32',
          configurationId: 'powershell-7-fixture',
          bunExecutable: process.execPath,
          host: { controlBase },
        },
      });
      const tool = config.extensions
        .flatMap((extension) => extension.tools ?? [])
        .find((tool) => tool.id === 'shell.execute');
      expect(tool?.description).not.toContain(powerShell.version);
      expect(config.workingEnvironment).toMatchObject({
        platform: 'win32',
        shell: { kind: 'powershell', version: powerShell.version, edition: 'Core' },
      });

      const command = 'Get-Location && [Console]::WriteLine($PSVersionTable.PSVersion.ToString())';
      const policy = createPowerShellCommandPolicy(powerShell, workspaceRoot, ripgrepAsset());
      expect(await policy.assess(command)).toMatchObject({ denial: null, uncertain: true });
      const job = await createWindowsShellJob({
        ...assets,
        ...windows,
        cwd: workspaceRoot,
        workspaceRoot,
        controlBase,
        executionScope: () => ({ filesystem: 'workspace_write', network: 'none' }),
      });
      const handle = await job.start({ command }, {
        sessionId: 'powershell-7',
        executionId: 'powershell-7-native',
        signal: AbortSignal.timeout(10_000),
      } as JobContext);
      let output = '';
      let errors = '';
      let result: ToolResult | undefined;
      try {
        for await (const event of job.observe(handle)) {
          if (event.type === 'output' && event.stream === 'stdout') output += event.content;
          if (event.type === 'output' && event.stream === 'stderr') errors += event.content;
          if (event.type === 'terminal') result = event.result;
        }
      } finally {
        await job.dispose(handle);
      }
      expect(result, errors).toMatchObject({
        outcome: 'succeeded',
        details: { exitCode: 0, cleanupConfirmed: true, processTreeStopped: true },
      });
      expect(output.trim().split(/\r?\n/u)).toContain(powerShell.version);
      const malformed = await job.start({ command: "Write-Output 'unterminated" }, {
        sessionId: 'powershell-7',
        executionId: 'syntax-error',
        signal: AbortSignal.timeout(10000),
      } as JobContext);
      let diagnostic = '';
      try {
        for await (const event of job.observe(malformed)) {
          if (event.type === 'output') diagnostic += event.content;
          if (event.type === 'terminal') expect(event.result.outcome).toBe('failed');
        }
      } finally {
        await job.dispose(malformed);
      }
      expect(diagnostic).toContain('unterminated');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  25000,
);

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'PowerShell 5.1 and 7 keep uncertain Tool and Job commands on the selected permission-mode path',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-powershell-full-policy-'));
    const workspace = join(root, 'workspace');
    const controlBase = join(root, 'control');
    const stateRoot = join(root, 'sandbox');
    try {
      for (const path of [workspace, controlBase, stateRoot]) mkdirSync(path, { mode: 0o700 });
      const shells = [
        await discoverWindowsPowerShell(),
        ...(installedPowerShell7 ? [installedPowerShell7] : []),
      ];
      const capabilities = [
        { kind: 'tool', definitionId: 'shell.execute', definitionVersion: '1' },
        { kind: 'job', definitionId: 'shell.command', definitionVersion: '1' },
      ] as const;
      writeFileSync(join(workspace, 'input.txt'), 'marker');
      for (const powerShell of shells) {
        const parser = createPowerShellCommandPolicy(powerShell, workspace, ripgrepAsset(), true);
        const mixed = await parser.assess(
          "git status; rg -n 'marker|other' input.txt; Get-Location",
        );
        expect(mixed.readOnly).toBeTrue();
        expect(mixed.gitSteps?.map((step) => step.pinRipgrep)).toEqual([false, true, false]);
        for (const command of [
          'git status; rg -L marker input.txt',
          'git status; rg marker ../outside',
          'git status; rg marker input.txt > saved.txt',
          'git status; rg marker input.txt | Select-Object -First 1',
        ]) {
          const result = await parser.assess(command);
          expect(result.gitSteps, command).toBeUndefined();
          expect(result.readOnly, command).toBeFalse();
        }
        const configuration = await createShellConfiguration({
          workspaceRoot: workspace,
          toolIds: ['shell.execute'],
          options: {
            platform: 'win32',
            configurationId: `powershell-full-${powerShell.version}`,
            supervisorPath: resolve(
              import.meta.dir,
              '../../../dist/platform/process/windows-shell/kite-windows-runner.exe',
            ),
            bunExecutable: process.execPath,
            shellExecutable: powerShell.executable.canonical,
            env: { PATH: powerShell.systemDirectory, USERPROFILE: root },
            windows: { kind: 'powershell', powerShell, stateRoot },
            host: { controlBase },
          },
        });
        for (const mode of ['accept_edits', 'auto', 'full'] as const) {
          const policy = createPermissionPolicy({
            readPolicy: () => ({
              mode,
              workspaceTrust: true,
              revision: 'fixture',
              allowed: capabilities,
            }),
            async describeCapability(request, snapshot) {
              const description = await configuration.describeRequest(request, snapshot);
              return {
                ...configuration.describe(request.definitionId),
                ...description,
                kind: request.kind,
                definitionId: request.definitionId,
                definitionVersion: request.definitionVersion,
                revision: 'fixture',
                hardAllowed: description?.hardAllowed === true,
              };
            },
          });
          for (const capability of capabilities) {
            const request = {
              ...capability,
              sessionId: 'session',
              runId: null,
              executionId: 'powershell-full',
              input: {
                command:
                  "function Invoke-Local { param([string]$Value) Write-Output $Value }; $value = 'done'; if ($value) { Invoke-Local $value }",
              },
              signal: AbortSignal.timeout(15000),
            };
            const decision = await policy.authorize(request);
            const schedulesAttachedJob = mode === 'accept_edits' && capability.kind === 'tool';
            if (mode === 'full' || schedulesAttachedJob) {
              expect(decision, powerShell.version).toMatchObject({ allowed: true });
              expect(decision.approval).toBeUndefined();
              expect(decision.check).toBeUndefined();
            } else {
              // This standalone policy has no Service-provided automatic
              // reviewer. An uncertain command still requires approval.
              expect(decision, powerShell.version).toMatchObject({
                allowed: false,
                reason: 'approval_required',
                approval: { request: { mode, reason: 'approval_required' } },
              });
              expect(decision.check).toBeUndefined();
            }
            if (schedulesAttachedJob) {
              const detached = await policy.authorize({
                ...request,
                input: { ...request.input, cancellation: 'detached' },
              });
              expect(detached).toMatchObject({ allowed: false, reason: 'approval_required' });
            }
            const malformed = await policy.authorize({
              ...request,
              input: { command: "Write-Output 'unterminated" },
            });
            expect(malformed.allowed).toBe(decision.allowed);
            if (!malformed.allowed) expect(malformed.reason).toBe('approval_required');
            for (const [command, reason] of [
              ["Start-Process -FilePath 'some.exe'", 'shell_powershell_delegation_unsupported'],
              [
                `Remove-Item -Force '${join(powerShell.systemDirectory, '*')}'`,
                'shell_command_hard_denied',
              ],
            ] as const) {
              const denied = await policy.authorize({ ...request, input: { command } });
              expect(denied).toMatchObject({ allowed: false, reason });
              expect(denied.approval).toBeUndefined();
              expect(denied.check).toBeUndefined();
            }
          }
        }
      }
      expect(readdirSync(controlBase)).toEqual([]);
      expect(readdirSync(stateRoot)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  60000,
);

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'Windows PowerShell 5.1 classifies exact effects without executing the input',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-powershell-policy-'));
    const workspace = join(root, '中文 空格');
    const outside = join(root, 'outside');
    mkdirSync(workspace);
    mkdirSync(outside);
    const junction = join(workspace, 'junction');
    symlinkSync(outside, junction, 'junction');
    const scope = { filesystem: 'workspace_write', network: 'none' };
    try {
      const shell = await discoverWindowsPowerShell();
      const policy = createPowerShellCommandPolicy(shell, workspace, ripgrepAsset());
      const search = String.raw`rg -n "BrowserWindow|setPath\(\"userData\"|zoo:action" input.txt package.json`;
      expect((await policy.assess(search)).readOnly).toBeFalse();
      const quoted = search.replaceAll(String.raw`\"`, String.raw`\x22`);
      expect(await policy.assess(quoted)).toMatchObject({
        readOnly: true,
        uncertain: false,
        fileOperands: [
          { path: 'input.txt', write: false },
          { path: 'package.json', write: false },
        ],
      });
      const read = await policy.assess(
        "Get-ChildItem -Name; Get-Content -LiteralPath '中文文件.txt' | rg.exe --no-config '你好'",
      );
      writeFileSync(join(workspace, 'hash input.txt'), 'plain');
      writeFileSync(join(workspace, '.env'), 'protected test text');
      writeFileSync(join(workspace, 'entries.zip'), 'fixture for static classification');
      const systemTar = shell.systemDirectory + '\\tar.exe';
      for (const command of [
        "Get-FileHash -Algorithm SHA256 -LiteralPath 'hash input.txt'",
        "Microsoft.PowerShell.Utility\\Get-FileHash -LiteralPath 'hash input.txt'",
        `& '${systemTar}' -tf entries.zip`,
      ])
        expect(await policy.assess(command), command).toMatchObject({
          readOnly: true,
          uncertain: false,
        });
      for (const command of [
        "Get-FileHash -LiteralPath 'hash input.txt' -Algorithm MD5",
        "Get-FileHash -LiteralPath '.env' -Algorithm SHA256",
        "Get-FileHash -Path 'hash input.txt' -Algorithm SHA256",
        "Get-FileHash -LiteralPath '..\\outside\\hash input.txt' -Algorithm SHA256",
        "Get-FileHash -LiteralPath 'hash input.txt' > output.txt",
        "Get-FileHash -LiteralPath 'hash input.txt'; Set-Content other.txt x",
        'tar.exe -tf entries.zip',
        `& '${systemTar}' -xf entries.zip`,
      ])
        expect(await policy.assess(command), command).toMatchObject({ readOnly: false });

      expect(read).toMatchObject({
        readOnly: true,
        pinRipgrep: 'script',
        network: false,
        uncertain: false,
        outsideWrite: false,
        denial: null,
      });
      expect(await policy.assess("rg.exe --no-config '你好' '中文文件.txt'")).toMatchObject({
        readOnly: true,
        pinRipgrep: 'command',
      });

      expect(
        await policy.assess(
          "Microsoft.PowerShell.Management\\Get-Content -LiteralPath 'input.txt'",
        ),
      ).toMatchObject({ readOnly: true, uncertain: false });
      expect(await policy.assess("./Get-Content -LiteralPath 'input.txt'")).toMatchObject({
        readOnly: false,
        uncertain: true,
      });
      for (const program of ['./rg.exe', '.\\rg.exe'])
        expect(await policy.assess(`${program} --files`)).toMatchObject({
          readOnly: false,
          uncertain: true,
        });
      for (const command of [
        'rg.exe --files --glob "*.txt"',
        'rg.exe -n needle -l input.txt',
        'rg.exe -n -g "*.txt" needle . | Select-Object -First 40',
        "Get-Content -LiteralPath 'input.txt' -TotalCount 40",
      ])
        expect(await policy.assess(command), command).toMatchObject({
          readOnly: true,
          uncertain: false,
        });
      for (const command of [
        "Get-Content -LiteralPath 'credentials.json'",
        "Get-Content -LiteralPath '.pypirc'",
        "rg.exe needle '.env.local'",
        'rg.exe -e -- --pre helper input.txt',
        'rg.exe -e -- --search-zip input.txt',
        'rg.exe --hostname-bin helper needle input.txt',
        'rg.exe needle input.txt 2> output.txt',
        '#Requires -Modules SomeModule\nGet-Location',
        'Get-Content -LiteralPath "input.txt" | Select-Object -Property @{Expression={Get-Item x}}',
      ])
        expect((await policy.assess(command)).readOnly, command).toBeFalse();
      for (const option of ['-f', '--file']) {
        expect(await policy.assess(`rg.exe ${option} 'patterns.txt' input.txt`)).toMatchObject({
          readOnly: true,
          uncertain: false,
        });
        expect(
          await policy.assess(`rg.exe ${option} '../outside/patterns.txt' input.txt`),
        ).toMatchObject({ readOnly: false, uncertain: true });
      }

      const write = await policy.assess(
        "Set-Content -LiteralPath 'marker.txt' -Value '内容'; '文本' > 'redirected.txt'",
      );
      expect(write.readOnly).toBeFalse();
      expect(powerShellScopeDenial(write, scope)).toBeNull();
      expect(existsSync(join(workspace, 'marker.txt'))).toBeFalse();
      expect(existsSync(join(workspace, 'redirected.txt'))).toBeFalse();

      const external = await policy.assess("Write-Output '内容' > '../outside/result.txt'");
      expect(powerShellScopeDenial(external, scope)).toBe('shell_filesystem_permission_required');
      expect(powerShellScopeDenial(external, { ...scope, filesystem: 'full_access' })).toBeNull();
      expect(
        (await policy.assess("Get-Content -LiteralPath 'junction\\result.txt'")).uncertain,
      ).toBeTrue();

      const internet = await policy.assess(
        "curl -UseBasicParsing 'http://127.0.0.1:8' -OutFile '../outside/body.txt'",
      );
      expect(powerShellScopeDenial(internet, { ...scope, filesystem: 'full_access' })).toBe(
        'shell_network_permission_required',
      );
      expect(powerShellScopeDenial(internet, { ...scope, network: 'internet' })).toBe(
        'shell_filesystem_permission_required',
      );
      expect(
        powerShellScopeDenial(internet, { filesystem: 'full_access', network: 'internet' }),
      ).toBeNull();
      expect(
        (await policy.assess("Write-Output $(Invoke-RestMethod 'http://127.0.0.1:8')")).network,
      ).toBeTrue();
      expect(
        (await policy.assess("Get-ChildItem -LiteralPath '\\\\server\\share'")).network,
      ).toBeTrue();

      for (const script of [
        "& './script.ps1'",
        'Get-ChildItem | Remove-Item',
        "$target = 'marker.txt'; Get-Content $target",
      ])
        expect((await policy.assess(script)).uncertain).toBeTrue();
      expect(await policy.assess("& './with space.ps1' -Count 3")).toMatchObject({
        uncertain: true,
        entryScript: './with space.ps1',
      });
      for (const script of [
        '& $script',
        ". './script.ps1'",
        "& './script.ps1' | Out-String",
        "& './script.ps1'; Get-Location",
        "#Requires -Modules SomeModule\n& './script.ps1'",
      ])
        expect((await policy.assess(script)).entryScript, script).toBeUndefined();
      expect(await policy.assess("Write-Output 'one' && Write-Output 'two'")).toMatchObject({
        denial: null,
        uncertain: true,
        readOnly: false,
      });
      expect((await policy.assess("Start-Process -FilePath 'some.exe'")).denial).toBe(
        'shell_powershell_delegation_unsupported',
      );
      expect((await policy.assess(`rm -Force '${join(shell.systemDirectory, '*')}'`)).denial).toBe(
        'shell_command_hard_denied',
      );
    } finally {
      rmSync(junction);
      rmSync(root, { recursive: true, force: true });
    }
  },
  25000,
);

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'PowerShell Job rejects changed reviewed script bytes and path assessments before launch',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-powershell-dispatch-'));
    const workspace = join(root, 'workspace');
    const control = join(root, 'control');
    const stateRoot = join(root, 'sandbox');
    const outside = join(root, 'other');
    const path = join(workspace, 'docs');
    try {
      for (const directory of [workspace, control, stateRoot, outside, path])
        mkdirSync(directory, { mode: 0o700 });
      const powerShell = await discoverWindowsPowerShell();
      const configuration = await createShellConfiguration({
        workspaceRoot: workspace,
        toolIds: ['shell.execute'],
        options: {
          platform: 'win32',
          configurationId: 'powershell-dispatch-fixture',
          supervisorPath: resolve(
            import.meta.dir,
            '../../../dist/platform/process/windows-shell/kite-windows-runner.exe',
          ),
          bunExecutable: process.execPath,
          shellExecutable: powerShell.executable.canonical,
          env: { PATH: powerShell.systemDirectory, USERPROFILE: root },
          windows: { kind: 'powershell', powerShell, stateRoot },
          host: {
            controlBase: control,
          },
        },
      });
      const tool = configuration.extensions
        .flatMap((extension) => extension.tools ?? [])
        .find((tool) => tool.id === 'shell.execute');
      expect(tool?.description).not.toContain(powerShell.version);
      expect(configuration.workingEnvironment).toMatchObject({
        platform: 'win32',
        shell: { kind: 'powershell', version: powerShell.version, edition: 'Desktop' },
      });
      const job = configuration.extensions
        .flatMap((extension) => extension.jobs ?? [])
        .find((definition) => definition.id === 'shell.command')!;
      const input = { command: "Get-Content -LiteralPath 'docs/input.txt'" };
      const request: AuthorizationRequest = {
        kind: 'job',
        definitionId: job.id,
        definitionVersion: job.version,
        sessionId: 'session',
        runId: null,
        executionId: 'powershell-dispatch',
        input,
        signal: AbortSignal.timeout(15000),
      };
      const descriptor = (await configuration.describeRequest(request))!;
      expect(descriptor).toMatchObject({ safeRead: true, hardAllowed: true });
      expect(descriptor.commandDigest).toHaveLength(64);
      expect(await configuration.commandDigest(request)).toBe(descriptor.commandDigest!);
      const policy = createPermissionPolicy({
        readPolicy: () => ({
          mode: 'accept_edits',
          workspaceTrust: true,
          revision: 'fixture',
          allowed: [{ kind: 'job', definitionId: job.id, definitionVersion: job.version }],
        }),
        describeCapability: () => ({
          ...configuration.describe(job.id),
          ...descriptor,
          kind: 'job',
          definitionId: job.id,
          definitionVersion: job.version,
          revision: 'fixture',
          hardAllowed: descriptor.hardAllowed === true,
        }),
      });
      const accepted = await policy.authorize(request);
      expect(accepted.allowed).toBeTrue();

      const script = join(path, 'entry.ps1');
      const inspectUpload = (command: string) =>
        configuration.prepareRiskReview({
          ...request,
          kind: 'tool',
          definitionId: 'shell.execute',
          executionId: 'powershell-inspect',
          input: { command, workdir: 'docs' },
        });
      writeFileSync(join(path, 'asset.png'), Buffer.from([0, 1, 2]));
      writeFileSync(join(path, 'hidden.png'), 'protected');
      expect(
        (await inspectUpload('happywan upload --file hidden.png'))?.material.fileEvidence,
      ).toMatchObject({ files: [{ availability: 'unavailable' }] });
      rmSync(join(path, 'hidden.png'));
      const simpleUpload = {
        ...request,
        kind: 'tool' as const,
        definitionId: 'shell.execute',
        input: { command: 'happywan upload --file asset.png', workdir: 'docs' },
      };
      // A literal upload can be reviewed, but never becomes a persistent workspace rule.
      expect(await configuration.commandPrefix(simpleUpload)).toBeUndefined();
      expect((await inspectUpload(simpleUpload.input.command))?.material.literalArgv).toEqual([
        'happywan',
        'upload',
        '--file',
        'asset.png',
      ]);
      for (const command of [
        'happywan upload $file',
        'happywan upload a.png; Get-Content b',
        'happywan upload a.png > log.txt',
      ]) {
        expect(
          await configuration.commandPrefix({ ...simpleUpload, input: { command } }),
        ).toBeUndefined();
      }
      const upload = await inspectUpload("& 'happywan.exe' upload --file './asset.png'");
      expect(upload?.material.fileEvidence).toMatchObject({
        files: [{ path: './asset.png', availability: 'available', byteLength: 3 }],
        truncated: false,
      });
      expect((await inspectUpload('happywan upload $file'))?.material.fileEvidence).toBeUndefined();
      rmSync(join(path, 'asset.png'));
      const scriptInput = { command: "& './entry.ps1'", workdir: 'docs' };
      const scriptRequest = { ...request, executionId: 'powershell-script', input: scriptInput };
      const scriptText = "Write-Output 'reviewed'\n";
      writeFileSync(script, scriptText);
      const toolReview = await configuration.prepareRiskReview({
        ...scriptRequest,
        kind: 'tool',
        definitionId: 'shell.execute',
        executionId: 'powershell-script-tool',
      });
      const jobReview = await configuration.prepareRiskReview(scriptRequest);
      expect(toolReview?.fingerprint).toBe(jobReview?.fingerprint);
      expect(jobReview?.material.directScripts).toMatchObject([
        { path: './entry.ps1', resolvedPath: script, text: scriptText, complete: true },
      ]);
      writeFileSync(join(outside, 'entry.ps1'), "Write-Output 'outside the workspace'\n");
      const outsideReview = await configuration.prepareRiskReview({
        ...scriptRequest,
        kind: 'tool',
        definitionId: 'shell.execute',
        executionId: 'powershell-outside-script',
        input: { ...scriptInput, workdir: outside },
      });
      expect(outsideReview?.material.directScripts).toEqual([
        {
          path: './entry.ps1',
          availability: 'unavailable',
          reason: 'entry_bytes_unavailable',
          complete: false,
        },
      ]);
      writeFileSync(script, "Write-Output 'changed'\n");
      await expect(
        job.start(scriptInput, {
          sessionId: request.sessionId,
          executionId: scriptRequest.executionId,
          signal: request.signal,
          dispatchAuthorization: { revision: 'fixture', materialReviewed: true },
        }),
      ).rejects.toThrow('authorization_check_unavailable');
      rmSync(script);

      rmdirSync(path);
      symlinkSync(outside, path, 'junction');
      const changed = await configuration.describeRequest(request);
      expect(changed).toMatchObject({ requiresApproval: true, hardAllowed: true });
      const auto = await configuration.describeRequest(request, {
        mode: 'auto',
        revision: 'fixture',
        workspaceTrust: true,
        allowed: [],
      });
      expect(auto?.hardAllowed).toBeTrue();
      expect(auto?.safeRead).toBeUndefined();
      expect(auto?.requiresApproval).toBeUndefined();
      expect(changed?.commandDigest).not.toBe(descriptor.commandDigest);
      const result = await job
        .start(input, {
          sessionId: request.sessionId,
          executionId: request.executionId,
          signal: request.signal,
          dispatchAuthorization: accepted,
        })
        .catch((error: unknown) => error);
      expect(result).toBeInstanceOf(JobStartError);
      expect(result).toMatchObject({ message: 'shell_workdir_changed', handle: undefined });
      expect(readdirSync(control)).toEqual([]);
    } finally {
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(path);
      rmSync(root, { recursive: true, force: true });
    }
  },
  25000,
);

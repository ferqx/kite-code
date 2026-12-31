import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  buildNodeSqliteEngine,
  nodeSqliteEngineDirectory,
} from '../../../packages/agent/scripts/build-node-sqlite';
import { buildTerminalBundle } from '../../../scripts/release/terminal-bundle';
import {
  parseUnifiedPlatformArgs,
  runUnifiedPlatformProbe,
  sealUnifiedPlatform,
} from '../../../scripts/release/unified-platform-probe';
import {
  parseUnifiedPlatformVerifyArgs,
  verifyUnifiedPlatformReport,
} from '../../../scripts/release/unified-platform-verify';

test('platform argv is closed and cannot enable Shell, providers or capability claims', () => {
  for (const args of [
    [],
    ['--candidate=/x'],
    ['--candidate=relative', '--output=/x'],
    ['--candidate=/x', '--output=/x', '--effectful'],
    ['--candidate=/x', '--candidate=/y'],
  ])
    expect(() => parseUnifiedPlatformArgs(args)).toThrow();
  expect(parseUnifiedPlatformArgs(['--candidate=/x', '--output=/y'])).toEqual({
    candidate: '/x',
    output: '/y',
  });
  expect(() => parseUnifiedPlatformVerifyArgs(['--report=/x', '--mode=full'])).toThrow();
});
test('malformed/future report and unsupported production declarations are rejected', () => {
  expect(verifyUnifiedPlatformReport(null, 'diagnostic')).toEqual([
    'platform_report_structure_invalid',
  ]);
  const forged = sealUnifiedPlatform({
    version: 1,
    status: 'passed',
    cleanup: 'confirmed',
    effectfulQualified: true,
    productionQualified: true,
  });
  expect(verifyUnifiedPlatformReport(forged, 'diagnostic')).toContain(
    'platform_report_fields_invalid',
  );
  expect(verifyUnifiedPlatformReport(forged, 'formal')).toContain(
    'platform_native_cases_incomplete',
  );
});
test('actual invalid argv performs no profile, candidate or report I/O', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'kite-platform-invalid-')));
  try {
    const child = Bun.spawn(
      [
        process.execPath,
        resolve(import.meta.dir, '../../../scripts/release/unified-platform-probe.ts'),
        `--candidate=${join(home, 'candidate')}`,
        `--output=${join(home, 'report.json')}`,
        '--effectful',
      ],
      {
        cwd: home,
        // Bun otherwise writes its TypeScript transpiler cache before this script executes.
        env: { HOME: home, PATH: process.env.PATH ?? '', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const output = new Response(child.stdout).text();
    const error = new Response(child.stderr).text();
    expect(await child.exited).not.toBe(0);
    expect(await output).toBe('');
    expect(await error).toContain('unified_platform_arguments_invalid');
    expect(readdirSync(home)).toEqual([]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
test.skipIf(!['darwin'].includes(process.platform))(
  'actual relocated default platform diagnostic proves macOS default Shell, Files, runtime file baselines, SQLite and two shared leases',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-platform-test-')));
    try {
      // Keep the candidate's measured identity checks independent of the
      // hosted image's rolling Homebrew SQLite version.
      await buildNodeSqliteEngine(root);
      const candidate = await buildTerminalBundle({
        destination: join(root, 'candidate'),
        sqliteLibrary: join(root, nodeSqliteEngineDirectory, 'libsqlite3.dylib'),
      });
      const report = await runUnifiedPlatformProbe(candidate.root);
      if (report.status !== 'passed') throw Error(JSON.stringify(report));
      expect(report.status).toBe('passed');
      expect(verifyUnifiedPlatformReport(report, 'diagnostic')).toEqual([]);
      const { digest: _digest, native, ...body } = report;
      const measured = native as { commit: string; dirty: boolean; passed: string[] };
      expect(measured.passed).toHaveLength(5);
      expect(verifyUnifiedPlatformReport(report, 'formal')).toEqual(
        measured.dirty ? ['platform_source_mismatch'] : [],
      );
      const reported = body.candidate as Record<string, unknown>;
      const clean = {
        ...body,
        candidate: { ...reported, source: { commit: measured.commit, dirty: false } },
        native: { ...measured, dirty: false },
      };
      expect(verifyUnifiedPlatformReport(sealUnifiedPlatform(clean), 'formal')).toEqual([]);
      const legacy = sealUnifiedPlatform({
        ...body,
        effectfulQualified: false,
        productionQualified: false,
        missing: ['native_resource_limits_not_qualified'],
      });
      expect(verifyUnifiedPlatformReport(legacy, 'diagnostic')).toEqual([
        'platform_report_fields_invalid',
        'platform_native_evidence_invalid',
      ]);
      expect(verifyUnifiedPlatformReport(legacy, 'formal')).toContain(
        'platform_native_cases_incomplete',
      );
      for (const change of [
        { exitCode: 1 },
        { passed: measured.passed.slice(1) },
        { passed: measured.passed.map(() => measured.passed[0]) },
      ]) {
        const incomplete = sealUnifiedPlatform({
          ...clean,
          native: { ...clean.native, ...change },
        });
        expect(verifyUnifiedPlatformReport(incomplete, 'formal')).toContain(
          'platform_native_cases_incomplete',
        );
      }
      for (const change of [{ dirty: true }, { commit: '0'.repeat(40) }]) {
        expect(
          verifyUnifiedPlatformReport(
            sealUnifiedPlatform({ ...clean, native: { ...clean.native, ...change } }),
            'formal',
          ),
        ).toContain('platform_source_mismatch');
      }
      const widened = sealUnifiedPlatform({ ...clean, productionQualified: true });
      expect(verifyUnifiedPlatformReport(widened, 'formal')).toContain(
        'platform_report_fields_invalid',
      );
      const future = sealUnifiedPlatform({ ...clean, future: { raw: 'not qualification' } });
      expect(verifyUnifiedPlatformReport(future, 'diagnostic')).toContain(
        'platform_report_fields_invalid',
      );
      const corrupt = { ...report, digest: '0'.repeat(64) };
      expect(verifyUnifiedPlatformReport(corrupt, 'diagnostic')).toContain(
        'platform_report_digest_mismatch',
      );
      if (process.platform === 'darwin') {
        const evidence = body.evidence as Record<string, unknown>;
        const shell = evidence.shell as Record<string, unknown>;
        expect(shell).toMatchObject({
          status: 'passed',
          jobs: 1,
          processTreeStopped: true,
          coldRead: true,
          noReplay: true,
        });
        const unavailable = sealUnifiedPlatform({
          ...clean,
          platform: 'win32',
          arch: 'x64',
          evidence: {
            ...evidence,
            shell: {
              status: 'unavailable',
              commandId: 'no-default-shell',
              reason: 'shell_unavailable',
              providerCalls: 0,
              jobs: 0,
            },
          },
        });
        expect(verifyUnifiedPlatformReport(unavailable, 'diagnostic')).toContain(
          'platform_shell_case_invalid',
        );
        for (const field of ['processTreeStopped', 'coldRead', 'noReplay']) {
          const forged = sealUnifiedPlatform({
            ...clean,
            evidence: { ...evidence, shell: { ...shell, [field]: false } },
          });
          expect(verifyUnifiedPlatformReport(forged, 'formal')).toContain(
            'platform_shell_case_invalid',
          );
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  120000,
);

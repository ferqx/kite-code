import { expect, test } from 'bun:test';
import { link, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuthorizationRequest } from '../../../src/extensions';
import {
  describeDocumentDelivery,
  officePublication,
} from '../../../src/permissions/document-delivery';
import { createShellConfiguration } from '../../../src/permissions/shell';
import { verifyDocumentHelper } from '../../../src/tools/documents/document-runtime';

const posix = '"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" stage --input ';
const ps = '& $env:KITE_DOCUMENTS_BUN --no-install $env:KITE_DOCUMENTS_HELPER stage --input ';

test('document delivery identifies only a standalone bundled stage and exact current-workspace file', async () => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'kite-stage-policy-')));
  try {
    const root = join(temp, 'workspace');
    const source = join(root, '发布 初稿.pptx');
    const outside = join(temp, 'external.pptx');
    const protectedDir = join(root, 'protected');
    await mkdir(protectedDir, { recursive: true });
    await writeFile(source, 'editable source');
    await writeFile(outside, 'not visible to this operation');
    await writeFile(join(protectedDir, 'report.pptx'), 'protected');
    await writeFile(join(root, '.private.pptx'), 'protected');
    if (process.platform !== 'win32') await symlink(temp, join(root, 'alias'), 'dir');
    await link(outside, join(root, 'linked.pptx'));
    const inspect = (command: string, powershell = false) =>
      describeDocumentDelivery({
        command,
        powershell,
        cwd: root,
        root,
        enabled: true,
        protectedPaths: [protectedDir],
      });
    const positive = inspect(`${posix}'发布 初稿.pptx'`);
    expect(positive).toMatchObject({ source, sourceRoot: root, outputName: '发布 初稿.pptx' });
    expect(inspect(`${ps}'发布 初稿.pptx'`, true)).toEqual(positive);
    expect(inspect(`${posix}"$PWD/发布 初稿.pptx"`)).toEqual(positive);
    const workspaceInput = (input: string, boundWorkspace = false) =>
      describeDocumentDelivery({
        command: posix + input,
        root,
        cwd: protectedDir,
        powershell: false,
        enabled: true,
        boundWorkspace,
        protectedPaths: [protectedDir],
      });
    expect(workspaceInput('"$KITE_WORKSPACE_DIR/发布 初稿.pptx"')).toBeUndefined();
    expect(workspaceInput('"$KITE_WORKSPACE_DIR/发布 初稿.pptx"', true)).toEqual(positive);
    expect(workspaceInput('"$KITE_WORKSPACE_DIR/../external.pptx"', true)).toBe('invalid-source');
    expect(workspaceInput('"$KITE_WORKSPACE_DIR/protected/report.pptx"', true)).toBe(
      'invalid-source',
    );
    for (const value of [
      '"$KITE_WORKSPACE_DIR/$FILE"',
      '"$KITE_WORKSPACE_DIR/$(pwd)"',
      '"$KITE_WORKSPACE_DIR/发布 初稿.pptx" && true',
      '"$OTHER/发布 初稿.pptx"',
    ])
      expect(workspaceInput(value, true)).toBeUndefined();
    for (const name of [
      outside,
      '../external.pptx',
      'protected/report.pptx',
      '.private.pptx',
      'linked.pptx',
      'report.pptx:stream',
    ]) {
      expect(inspect(`${posix}'${name}'`)).toBe('invalid-source');
    }
    if (process.platform !== 'win32')
      expect(inspect(`${posix}'alias/external.pptx'`)).toBe('invalid-source');
    for (const command of [
      `printf 'validation'; ${posix}'发布 初稿.pptx'`,
      `${posix}'发布 初稿.pptx' > copied.txt`,
      `${posix}"$FILE"`,
      `${posix}report.pptx\t--extra`,
      `${posix}'发布 初稿.pptx' && true`,
      `fake-launcher --no-install "$KITE_DOCUMENTS_HELPER" stage --input '发布 初稿.pptx'`,
    ])
      expect(inspect(command)).toBeUndefined();
    await writeFile(source, 'replacement with different size');
    expect(inspect(`${posix}'发布 初稿.pptx'`)).not.toEqual(positive);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('stage refuses source replacement after Shell review and leaves output empty', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kite-stage-race-')));
  try {
    const workspace = join(root, 'workspace');
    const output = join(root, 'job', 'out');
    await mkdir(output, { recursive: true });
    await mkdir(workspace);
    const path = join(workspace, 'report.pptx');
    await writeFile(path, 'expected file bytes');
    const delivery = describeDocumentDelivery({
      command: `${posix}report.pptx`,
      powershell: false,
      cwd: workspace,
      root: workspace,
      enabled: true,
      protectedPaths: [],
    });
    if (!delivery || delivery === 'invalid-source') throw Error('fixture_delivery_not_planned');
    await writeFile(path, 'changed file bytes with different size');
    const result = Bun.spawnSync({
      cmd: [
        process.execPath,
        fileURLToPath(new URL('../../../src/tools/documents/kite-documents.ts', import.meta.url)),
        'stage',
        '--input',
        path,
        '--source-identity',
        delivery.sourceIdentity,
      ],
      env: { ...process.env, KITE_OUTPUT_DIR: output },
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain('document_source_changed');
    expect(await readdir(output)).toEqual([]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test.skipIf(process.platform !== 'darwin')(
  'enrolled macOS Shell exposes a scoped delivery fact without marking it read-only',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'kite-stage-enrolled-')));
    try {
      const workspace = join(root, 'workspace');
      const control = join(root, 'control');
      const staging = join(root, 'staging');
      await Promise.all([workspace, control, staging].map((path) => mkdir(path, { mode: 0o700 })));
      const supervisor = join(root, 'supervisor.js');
      const source = join(workspace, 'report.pptx');
      await writeFile(supervisor, '// prepare-only fixture; never launched');
      await writeFile(source, 'saved file');
      const helper = await verifyDocumentHelper();
      const enrolled = await createShellConfiguration({
        workspaceRoot: workspace,
        toolIds: ['shell.execute'],
        options: {
          platform: 'darwin',
          configurationId: 'document-delivery-shape',
          env: {
            PATH: '/usr/bin:/bin',
            KITE_DOCUMENTS_BUN: process.execPath,
            KITE_DOCUMENTS_HELPER: helper,
          },
          supervisorPath: supervisor,
          bunExecutable: process.execPath,
          shellExecutable: '/bin/sh',
          outputCollection: {
            async prepare() {
              throw Error('prepare_only_fixture');
            },
          },
          host: {
            controlBase: control,
            temporaryRoot: staging,
            protectedRoots: [],
            readonlyAssets: [],
            runtimeReadOnlyRoots: [],
          },
        },
      });
      const request: AuthorizationRequest = {
        kind: 'job',
        executionId: 'test-delivery',
        sessionId: 's',
        runId: 'r',
        definitionId: 'shell.command',
        definitionVersion: '1',
        input: { command: `${posix}report.pptx` },
        signal: new AbortController().signal,
      };
      const review = await enrolled.prepareRiskReview(request);
      expect(review).toMatchObject({
        reusable: false,
        material: {
          scope: { filesystem: 'workspace_write', network: 'none' },
          commandFacts: {
            source,
            operation: 'stage_existing_workspace_output',
            destination: 'host_owned_current_shell_job_output_directory',
            outputName: 'report.pptx',
            overwrites: false,
          },
        },
      });
      const description = await enrolled.describeRequest(request);
      expect(description?.hardAllowed).toBeTrue();
      expect(description?.safeRead).not.toBeTrue();
      const denied = await enrolled.describeRequest({
        ...request,
        input: { command: `${posix}../outside.pptx` },
      });
      expect(denied).toMatchObject({
        hardAllowed: false,
        denialReason: 'document_delivery_source_invalid',
      });
      const compound = await enrolled.prepareRiskReview({
        ...request,
        input: { command: `pwd; ${posix}report.pptx` },
      });
      expect(compound?.material.commandFacts).not.toMatchObject({
        operation: 'stage_existing_workspace_output',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test('automatic Office publishing accepts only the fixed helper and portable top-level names', () => {
  const command = `"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" publish --input 'draft.pptx' --out '年度报告 2026.pptx'`;
  expect(officePublication(command)).toEqual({
    source: 'draft.pptx',
    target: '年度报告 2026.pptx',
  });
  for (const raw of [
    command + '; pwd',
    command + '\n',
    command.replace('draft.pptx', '../draft.pptx'),
    command.replace('draft.pptx', 'draft.pdf'),
    command.replace('年度报告 2026.pptx', '.hidden.pptx'),
    command.replace('KITE_DOCUMENTS_HELPER', 'OTHER_HELPER'),
  ])
    expect(officePublication(raw)).toBeUndefined();
});

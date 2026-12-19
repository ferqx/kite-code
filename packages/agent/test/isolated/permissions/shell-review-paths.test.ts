import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuthorizationRequest } from '../../../src/extensions';
import { createShellConfiguration } from '../../../src/permissions/shell';

import { shellRiskInstructions } from '../../../src/shell-risk-review';

test('Shell review retains independent risk assessment and in-scope project reads', () => {
  expect(shellRiskInstructions.startsWith('Assess one exact Shell operation.')).toBe(true);
  expect(shellRiskInstructions).toContain('Authorization never lowers risk.');
  expect(shellRiskInstructions).toContain(
    'including uncertain scope or insufficient authorization: You must write reason in two short sentences',
  );
  expect(shellRiskInstructions).toContain('suggest one practical way');
  expect(shellRiskInstructions).toContain('Do not return a permission decision');
  expect(shellRiskInstructions).toContain('inside the active workspace or selected worktree');
  expect(shellRiskInstructions).toContain(
    'regardless of whether the actor is the parent or a child',
  );
  expect(shellRiskInstructions).toContain('not establish permission for a new effect');
  expect(shellRiskInstructions).toContain('do not substitute implementation_unknown');
  expect(shellRiskInstructions).toContain('independent authorized steps');
  expect(shellRiskInstructions).toContain('report the task as incomplete');
  expect(shellRiskInstructions).not.toContain('so the user can decide');
  expect(shellRiskInstructions).toContain('Never request manual approval.');
});

test.skipIf(process.platform !== 'darwin')(
  'Shell review captures ordinary Workspace scripts and excludes protected and external bytes',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-shell-review-paths-')));
    try {
      const workspace = join(root, 'workspace');
      const protectedRoot = join(workspace, 'private');
      mkdirSync(protectedRoot, { recursive: true });
      const control = join(root, 'control');
      mkdirSync(control);
      const supervisor = join(workspace, 'supervisor.js');
      writeFileSync(supervisor, '// fixed asset, never launched');
      const script = '#!/bin/sh\nprintf must-not-run\n';
      writeFileSync(join(workspace, 'script.sh'), script);
      writeFileSync(join(protectedRoot, 'script.sh'), 'protected script bytes');
      writeFileSync(join(root, 'external.sh'), 'outside workspace');
      const configuration = await createShellConfiguration({
        workspaceRoot: workspace,
        toolIds: ['shell.launch'],
        options: {
          platform: 'darwin',
          configurationId: 'review-paths',
          env: { PATH: '/usr/bin:/bin' },
          supervisorPath: supervisor,
          bunExecutable: process.execPath,
          shellExecutable: '/bin/sh',
          host: {
            controlBase: control,
            protectedRoots: [protectedRoot],
            readonlyAssets: [],
            runtimeReadOnlyRoots: [],
          },
        },
      });
      const request = (command: string): AuthorizationRequest => ({
        kind: 'tool',
        sessionId: 's',
        runId: 'r',
        executionId: 'tool',
        definitionId: 'shell.launch',
        definitionVersion: '1',
        input: { key: 'review', command, filesystem: 'full_access' },
        signal: new AbortController().signal,
      });
      const result = await configuration.prepareRiskReview(request('./script.sh'));
      expect(result?.material).toMatchObject({
        directScripts: [{ path: './script.sh', text: script, complete: true }],
      });
      const protectedReview = await configuration.prepareRiskReview(request('./private/script.sh'));
      expect(protectedReview?.material).toMatchObject({
        directScripts: [{ availability: 'unavailable', complete: false }],
      });
      expect(JSON.stringify(protectedReview?.material)).not.toContain('protected script bytes');
      const asset = await configuration.prepareRiskReview(request('./supervisor.js'));
      expect(asset?.material).toMatchObject({
        directScripts: [{ text: '// fixed asset, never launched', complete: true }],
      });
      const external = await configuration.prepareRiskReview(request(join(root, 'external.sh')));
      expect(external?.material).toMatchObject({
        directScripts: [{ availability: 'unavailable', complete: false }],
      });
    } finally {
      // Ordinary script fixtures only; no process or Git worktree is created.
      rmSync(root, { recursive: true, force: true });
    }
  },
);

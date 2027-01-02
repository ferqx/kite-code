/// <reference lib="es2023.array" />
import { afterEach, describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { cleanupTuiSystemFixtures } from '../../../../tests/tui-system/harness/fixture-lifecycle';
import {
  createMockModelServer,
  type MockModelServer,
} from '../../../../tests/tui-system/harness/fixtures';
import { submitCommand } from '../../../../tests/tui-system/harness/input-helpers';
import { type PtyProcess, spawnReadyTui } from '../../../../tests/tui-system/harness/pty-process';
import { waitForText } from '../../../../tests/tui-system/harness/terminal-screen';
import {
  createTestWorkspace,
  type TestWorkspace,
} from '../../../../tests/tui-system/harness/test-workspace';

const fixture = (name: string) => resolve(import.meta.dir, '../../../../tests/fixtures', name);
const envReference = (name: string) => `\${${name}}`;

describe('TUI PTY System — project MCP directory', () => {
  let tui: PtyProcess | undefined;
  let server: MockModelServer | undefined;
  let workspace: TestWorkspace | undefined;

  afterEach(async () => {
    await cleanupTuiSystemFixtures({ tuis: [tui], mockServers: [server], workspaces: [workspace] });
    tui = undefined;
    server = undefined;
    workspace = undefined;
  });

  test('shows project sources without a separate decision', async () => {
    server = createMockModelServer();
    server.setResponses([]);
    const markerName = 'project-mcp-started';
    workspace = createTestWorkspace({
      projectMcpServers: {
        project_stdio: {
          type: 'stdio',
          command: process.execPath,
          args: [fixture('mcp-auth-stdio-server.ts')],
          env: {
            MCP_AUTH_TOKEN: 'valid',
            MCP_EXPECTED_TOKEN: 'valid',
            MCP_AUTH_SCOPE: 'project',
            MCP_STARTUP_MARKER: envReference('MCP_STARTUP_MARKER'),
          },
          trust: 'trusted',
          tools: {
            authenticated_echo: {
              minimumApproval: 'none',
              retry: 'safe_read',
            },
          },
        },
      },
    });
    const markerPath = join(workspace.workspace, markerName);
    workspace.env.MCP_STARTUP_MARKER = markerPath;
    tui = await spawnReadyTui({
      cols: 120,
      rows: 40,
      mockServer: server,
      workspace,
      entryPath: join(import.meta.dir, '../../../../tests/tui-system/fixtures/mcp-project-tui.tsx'),
    });

    await submitCommand(tui, '/mcp', 20);
    await waitForText(() => tui!.viewport(), 'project_stdio', 10_000);
    expect(tui.viewport()).not.toContain('审核服务器');
    expect(tui.viewport()).not.toContain('需要审批');
  }, 30000);
});

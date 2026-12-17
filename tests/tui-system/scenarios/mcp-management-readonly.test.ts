import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startTestHttpServer } from '../../helpers/test-http-server';
import { cleanupTuiSystemFixtures } from '../harness/fixture-lifecycle';
import {
  createMockModelServer,
  type MockChatRequest,
  type MockModelServer,
  type MockResponse,
} from '../harness/fixtures';
import { submitCommand, submitUserMessage } from '../harness/input-helpers';
import { type PtyProcess, spawnReadyTui } from '../harness/pty-process';
import { screenContains, waitForCondition, waitForText } from '../harness/terminal-screen';
import {
  createTestWorkspace,
  observePersistedTurnEvents,
  type TestWorkspace,
} from '../harness/test-workspace';

function resultFor(request: MockChatRequest, id: string) {
  const body = request.messages.find(
    (row) => row.role === 'tool' && row.tool_call_id === id,
  )?.content;
  if (typeof body !== 'string') throw Error('missing_mcp_result_' + id);
  return JSON.parse(body);
}

function invokeRemote(
  searchId: string,
  server: string,
  id: string,
  args: Record<string, string>,
): MockResponse {
  return {
    response(request) {
      const items = resultFor(request, searchId).items;
      if (
        items?.length !== 1 ||
        items[0].server_name !== server ||
        items[0].input_schema !== undefined ||
        !items[0].name
      )
        throw Error('invalid_search_result');
      return {
        ...(['closed-mcp-call', 'call-mcp-tool'].includes(id)
          ? {
              expectedRequest: {
                toolResults: [{ toolCallId: searchId, contentIncludes: [items[0].name] }],
              },
            }
          : {}),
        message: {
          tool_calls: [{ id, name: items[0].name, args }],
        },
      };
    },
  };
}

function readResource(missing = false): MockResponse {
  return {
    response(request) {
      const rows = resultFor(request, 'list-mcp-resources').descriptors;
      const ref = rows.find(
        (item: { descriptor: { uri: string } }) =>
          item.descriptor.uri === 'docs://langgraph/overview',
      )?.resource_ref;
      if (!ref) throw Error('missing_resource_ref');
      const bytes = Buffer.from(ref.slice(3), 'base64url');
      if (missing) bytes.writeUInt32BE(rows.length, bytes.length - 4);
      return {
        ...(!missing
          ? {
              expectedRequest: {
                toolResults: [
                  {
                    toolCallId: 'list-mcp-resources',
                    contentIncludes: ['docs://langgraph/overview'],
                  },
                ],
              },
            }
          : {}),
        message: {
          tool_calls: [
            {
              id: missing ? 'read-missing-mcp-resource' : 'read-mcp-resource',
              name: 'call_tool',
              args: { type: 'resource', name: missing ? 'mr_' + bytes.toString('base64url') : ref },
            },
          ],
        },
      };
    },
  };
}

async function approveRemote(tui: PtyProcess, expectedId?: string) {
  let id: string | undefined;
  await waitForCondition(
    () => {
      const screen = tui.viewport();
      id = screen.match(/mcp\.mcp-[a-f0-9]{64}\.[a-f0-9]{32}/)?.[0];
      return screen.includes('仅此次') && !!id;
    },
    'ordinary remote tool approval',
    6000,
  ).catch((error) => {
    throw new Error(tui.viewport(), { cause: error });
  });
  if (expectedId) expect(id).toBe(expectedId);
  tui.write('\r');
  return id!;
}

describe('TUI PTY System — MCP Select management', () => {
  let tui: PtyProcess | undefined;
  let server: MockModelServer | undefined;
  let mcpServer: ReturnType<typeof Bun.serve> | undefined;
  let workspace: TestWorkspace | undefined;

  afterEach(async () => {
    await cleanupTuiSystemFixtures({
      tuis: [tui],
      mockServers: [server],
      servers: [mcpServer],
      workspaces: [workspace],
    });
  });

  test('opens a selected server in the read-only detail action menu', async () => {
    server = createMockModelServer();
    server.setResponses([]);
    mcpServer = startTestHttpServer({
      fetch: async (request) => {
        if (request.method === 'GET' || request.method === 'DELETE') {
          return new Response(null, { status: 405 });
        }
        const message = (await request.json()) as {
          id?: string | number;
          method?: string;
          params?: { protocolVersion?: string };
        };
        const result =
          message.method === 'initialize'
            ? {
                protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
                capabilities: {},
                serverInfo: { name: 'readonly-fixture', version: '1.0.0' },
              }
            : message.method === 'tools/list'
              ? { tools: [] }
              : message.method === 'prompts/list'
                ? { prompts: [] }
                : { resources: [] };
        return Response.json({ jsonrpc: '2.0', id: message.id, result });
      },
    });
    workspace = createTestWorkspace({
      configOverrides: {
        mcpServers: {
          fixture: {
            type: 'http',
            url: `${mcpServer.url.origin}/mcp`,
          },
        },
      },
      projectConfigOverrides: {},
    });
    expect(readFileSync(workspace.configPath, 'utf-8')).not.toContain('mcpServers');
    tui = await spawnReadyTui({
      cols: 120,
      rows: 40,
      mockServer: server,
      workspace,
      entryPath: join(import.meta.dir, '../fixtures/mcp-management-tui.tsx'),
    });

    await submitCommand(tui, '/mcp', 20);
    await waitForText(() => tui!.viewport(), 'MCP 服务器', 15_000);
    await waitForText(() => tui!.viewport(), '● 已连接', 15_000);
    expect(screenContains(tui.viewport(), '＋ 添加 MCP 服务器')).toBe(true);
    expect(screenContains(tui.viewport(), 'echo')).toBe(false);

    tui.write('\r');
    await waitForText(() => tui!.viewport(), '重新连接', 10_000);
    expect(screenContains(tui.viewport(), '禁用')).toBe(true);
    expect(screenContains(tui.viewport(), '移除')).toBe(true);
    expect(screenContains(tui.viewport(), 'A Add')).toBe(false);
    expect(screenContains(tui.viewport(), 'R Retry')).toBe(false);
  }, 40_000);

  test('sends inspected remote MCP arguments without a separate permit protocol', async () => {
    let toolCalls = 0;
    const remoteToolName = 'remote echo';
    mcpServer = startTestHttpServer({
      fetch: async (request) => {
        if (request.method === 'GET' || request.method === 'DELETE') {
          return new Response(null, { status: 405 });
        }
        const message = (await request.json()) as {
          id?: string | number;
          method?: string;
          params?: { protocolVersion?: string };
        };
        if (message.method === 'initialize') {
          return Response.json({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'closed-fixture', version: '1.0.0' },
            },
          });
        }
        if (message.method === 'tools/list') {
          return Response.json({
            jsonrpc: '2.0',
            id: message.id,
            result: {
              tools: [
                {
                  name: remoteToolName,
                  inputSchema: {
                    type: 'object',
                    properties: { message: { type: 'string' } },
                    required: ['message'],
                  },
                },
              ],
            },
          });
        }
        if (message.method === 'prompts/list') {
          return Response.json({ jsonrpc: '2.0', id: message.id, result: { prompts: [] } });
        }
        if (message.method === 'resources/list') {
          return Response.json({ jsonrpc: '2.0', id: message.id, result: { resources: [] } });
        }
        if (message.method === 'tools/call') {
          toolCalls += 1;
          return Response.json({
            jsonrpc: '2.0',
            id: message.id,
            result: { content: [{ type: 'text', text: 'remote echo accepted' }] },
          });
        }
        return new Response(null, { status: 202 });
      },
    });
    server = createMockModelServer();
    server.setResponses([
      {
        message: {
          tool_calls: [
            {
              id: 'inspect-closed-mcp',
              name: 'search_tools',
              args: { source: 'mcp', query: remoteToolName },
            },
          ],
        },
      },
      invokeRemote('inspect-closed-mcp', 'closed', 'closed-mcp-call', {
        message: 'must not leave the process',
      }),
      {
        expectedRequest: {
          toolResults: [
            { toolCallId: 'closed-mcp-call', contentIncludes: ['remote echo accepted'] },
          ],
        },
        message: { content: 'REMOTE_MCP_CALL_HANDLED' },
      },
    ]);
    workspace = createTestWorkspace({
      configOverrides: {
        mcpServers: {
          closed: {
            type: 'http',
            url: `${mcpServer.url.origin}/mcp`,
            tools: {
              [remoteToolName]: {
                effects: { filesystem: 'none', network: 'read', externalState: 'read' },
                minimumApproval: 'none',
                retry: 'never',
              },
            },
          },
        },
      },
      projectConfigOverrides: {},
    });
    tui = await spawnReadyTui({
      cols: 120,
      rows: 40,
      mockServer: server,
      workspace,
      entryPath: join(import.meta.dir, '../fixtures/mcp-management-tui.tsx'),
    });

    await submitUserMessage(tui, server, 'call the closed remote MCP tool', {
      delayMs: 20,
      timeout: 15_000,
    });
    await approveRemote(tui);

    await waitForText(() => tui!.outputSinceLastAction(), 'REMOTE_MCP_CALL_HANDLED', 20_000);

    expect(toolCalls).toBe(1);
    // Discovery may show the real name from the frozen catalogue. The obsolete
    // wire alias and remote call arguments are not client presentation.
    expect(tui.scrollback()).toContain('closed · remote echo');
    expect(tui.scrollback()).not.toContain('mcp__closed__' + remoteToolName);
    expect(tui.scrollback()).not.toContain('must not leave the process');
    expect(tui.scrollback()).not.toContain('Remote MCP content egress denied');
  }, 40_000);

  test(
    'discovers, binds, and executes an MCP tool during a real TUI conversation',
    async () => {
      let toolCalls = 0;
      let resourceReads = 0;
      let transportFailure = false;
      let failedTransportCalls = 0;
      const remoteToolName = 'search documentation / latest';
      mcpServer = startTestHttpServer({
        idleTimeout: 120,
        fetch: async (request) => {
          if (request.method === 'GET' || request.method === 'DELETE') {
            return new Response(null, { status: 405 });
          }
          const message = (await request.json()) as {
            id?: string | number;
            method?: string;
            params?: { protocolVersion?: string; uri?: string };
          };
          if (message.method === 'initialize') {
            return Response.json({
              jsonrpc: '2.0',
              id: message.id,
              result: {
                protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
                capabilities: { tools: {}, resources: { listChanged: true } },
                serverInfo: { name: 'conversation-fixture', version: '1.0.0' },
              },
            });
          }
          if (message.method === 'tools/list') {
            return Response.json({
              jsonrpc: '2.0',
              id: message.id,
              result: {
                tools: [
                  {
                    name: remoteToolName,
                    description: 'Search the documentation.',
                    inputSchema: {
                      type: 'object',
                      properties: { query: { type: 'string' } },
                      required: ['query'],
                    },
                  },
                ],
              },
            });
          }
          if (message.method === 'prompts/list') {
            return Response.json({ jsonrpc: '2.0', id: message.id, result: { prompts: [] } });
          }
          if (message.method === 'resources/list') {
            return Response.json({
              jsonrpc: '2.0',
              id: message.id,
              result: {
                resources: [
                  {
                    uri: 'docs://langgraph/overview',
                    name: 'LangGraph overview',
                    description: 'Remote prose must not enter the list result.',
                    mimeType: 'text/markdown',
                  },
                ],
              },
            });
          }
          if (message.method === 'resources/read') {
            resourceReads++;
            return Response.json({
              jsonrpc: '2.0',
              id: message.id,
              result: {
                contents: [
                  {
                    uri: message.params?.uri,
                    mimeType: 'text/markdown',
                    text: 'LangGraph resource content from MCP resources/read.',
                  },
                ],
              },
            });
          }
          if (message.method === 'tools/call') {
            toolCalls += 1;
            if (transportFailure) {
              failedTransportCalls++;
              return new Response('deliberate MCP failure', { status: 500 });
            }
            if (toolCalls > 1) {
              return Response.json({
                jsonrpc: '2.0',
                id: message.id,
                result: {
                  isError: true,
                  content: [{ type: 'text', text: 'provider_unavailable: deliberate MCP failure' }],
                },
              });
            }
            return Response.json({
              jsonrpc: '2.0',
              id: message.id,
              result: {
                content: [{ type: 'text', text: 'documentation result from MCP' }],
              },
            });
          }
          return new Response(null, { status: 202 });
        },
      });
      server = createMockModelServer();
      const longMcpSummary = [
        'MCP conversation completed successfully.',
        ...Array.from(
          { length: 36 },
          (_, index) => `Documentation summary line ${index + 1}: stable MCP content.`,
        ),
        '',
        'TAIL_MARKER: the final MCP summary paragraph is visible before the prompt.',
      ].join('\n');
      server.setResponses([
        {
          message: {
            tool_calls: [
              {
                id: 'search-capabilities',
                name: 'search_tools',
                args: { server_name: 'docs', query: 'search documentation' },
              },
            ],
          },
        },
        invokeRemote('search-capabilities', 'docs', 'call-mcp-tool', { query: 'runtime binding' }),
        {
          expectedRequest: {
            toolResults: [
              { toolCallId: 'call-mcp-tool', contentIncludes: ['documentation result from MCP'] },
            ],
          },
          message: { content: longMcpSummary },
        },
        invokeRemote('search-capabilities', 'docs', 'call-failing-mcp-tool', {
          query: 'failure isolation',
        }),
        {
          expectedRequest: {
            toolResults: [
              { toolCallId: 'call-failing-mcp-tool', contentIncludes: ['provider_unavailable'] },
            ],
          },
          message: {
            content: 'The MCP call failed, but the TUI conversation continued normally.',
          },
        },
        {
          response(request) {
            const serverId = resultFor(request, 'search-capabilities').items[0].server_id;
            return {
              message: {
                tool_calls: [
                  {
                    id: 'get-docs-connection',
                    name: 'search_tools',
                    args: { type: 'resource', server_id: serverId },
                  },
                ],
              },
            };
          },
        },
        {
          response(request) {
            const connectionRef = resultFor(request, 'get-docs-connection').connection_ref;
            if (!connectionRef) throw Error('missing_connection_ref');
            return {
              expectedRequest: {
                toolResults: [
                  { toolCallId: 'get-docs-connection', contentIncludes: [connectionRef] },
                ],
              },
              message: {
                tool_calls: [
                  {
                    id: 'list-mcp-resources',
                    name: 'search_tools',
                    args: { type: 'resource', connection_ref: connectionRef },
                  },
                ],
              },
            };
          },
        },
        readResource(),
        {
          expectedRequest: {
            toolResults: [
              {
                toolCallId: 'read-mcp-resource',
                contentIncludes: ['LangGraph resource content from MCP resources/read.'],
              },
            ],
          },
          message: {
            content: 'RESOURCE_TAIL: MCP resource discovery and reading completed.',
          },
        },
        readResource(true),
        {
          expectedRequest: {
            toolResults: [
              {
                toolCallId: 'read-missing-mcp-resource',
                contentIncludes: ['This request was not executed.'],
              },
            ],
          },
          message: {
            content: 'RESOURCE_FAILURE_RECOVERED: the conversation continued after the read error.',
          },
        },
        invokeRemote('search-capabilities', 'docs', 'call-http500-mcp-tool', {
          query: 'actual HTTP500 unknown effect',
        }),
        {
          expectedRequest: {
            toolResults: [
              { toolCallId: 'call-http500-mcp-tool', contentIncludes: ['Outcome unknown'] },
            ],
          },
          message: { content: 'The remote outcome is unverified. I did not repeat the call.' },
        },
      ]);
      workspace = createTestWorkspace({
        configOverrides: {
          mcpServers: {
            docs: {
              type: 'http',
              url: `${mcpServer.url.origin}/mcp`,
              tools: {
                [remoteToolName]: {
                  effects: { filesystem: 'none', network: 'read', externalState: 'read' },
                  minimumApproval: 'none',
                  retry: 'never',
                },
              },
            },
          },
        },
        projectConfigOverrides: {},
      });
      tui = await spawnReadyTui({
        cols: 120,
        rows: 40,
        mockServer: server,
        workspace,
        entryPath: join(import.meta.dir, '../fixtures/mcp-management-tui.tsx'),
      });

      const conversationFrames = tui.markScreen();
      await submitUserMessage(tui, server, 'search the documentation with MCP', {
        delayMs: 20,
        timeout: 15_000,
      });
      const remoteId = await approveRemote(tui);

      await waitForText(
        () => tui!.outputSinceLastAction(),
        'TAIL_MARKER: the final MCP summary paragraph is visible before the prompt.',
        20_000,
      );
      await waitForCondition(
        () =>
          tui!
            .screenFramesSince(conversationFrames)
            .some(
              (frame) =>
                screenContains(
                  frame,
                  'TAIL_MARKER: the final MCP summary paragraph is visible before the prompt.',
                ) && screenContains(frame, '❯'),
            ),
        'final MCP tail and interactive prompt to coexist in one parsed terminal frame',
        10_000,
      );

      expect(toolCalls).toBe(1);
      expect(screenContains(tui.viewport(), '❯')).toBe(true);
      const requests = server.getWorkRequests();
      expect(requests).toHaveLength(3);
      expect(requests[0]?.body.tools).toContainEqual(
        expect.objectContaining({
          function: expect.objectContaining({ name: 'search_tools' }),
        }),
      );
      expect(requests[2]?.body.tools).toEqual(requests[1]?.body.tools);
      const catalogue = resultFor(requests[1]!, 'search-capabilities');
      expect(catalogue.source).toBe('selected_tools');
      const discovered = catalogue.items;
      expect(discovered).toHaveLength(1);
      expect(discovered[0]).toMatchObject({
        server_name: 'docs',
      });
      expect(discovered[0]).not.toHaveProperty('input_schema');
      expect(requests[1]?.body.tools).toContainEqual(
        expect.objectContaining({
          function: expect.objectContaining({
            name: discovered[0].name,
            parameters: expect.objectContaining({ required: ['query'] }),
          }),
        }),
      );
      expect(discovered[0].name).toMatch(
        /^mcp_[a-z0-9_]+_search_documentation_latest_[a-f0-9]{8}$/,
      );
      expect(JSON.stringify(requests[0]?.body.tools)).not.toContain(discovered[0].name);
      expect(JSON.stringify(requests[1]?.body.tools)).toContain(discovered[0].name);
      expect(JSON.stringify(requests[2]?.messages)).toContain(discovered[0].name);
      expect(JSON.stringify(requests[2]?.messages)).toContain('documentation result from MCP');
      const clientConversation = tui.screenFramesSince(conversationFrames).join('\n');
      // Dynamic MCP execution must retain a concrete label; it must not regress
      // to the generic `● Tool` card that hides which lifecycle is running. Use
      // the captured frame history because a final Ink redraw may legitimately
      // move an earlier card out of the terminal's current scrollback snapshot.
      expect(clientConversation).toContain(`● docs · ${remoteToolName}`);
      expect(clientConversation).not.toContain('mcp:dynamic_tool');
      expect(clientConversation).not.toContain('● Tool');
      expect(clientConversation).toContain(remoteToolName);
      expect(clientConversation).not.toContain(`mcp__docs__${remoteToolName}`);
      expect(clientConversation).not.toContain('runtime binding');
      expect(clientConversation).not.toContain('documentation result from MCP');

      await submitUserMessage(tui, server, 'call the same MCP tool again', {
        delayMs: 20,
        timeout: 15_000,
      });
      await approveRemote(tui, remoteId);
      await waitForText(
        () => tui!.outputSinceLastAction(),
        'The MCP call failed, but the TUI conversation continued normally.',
        20_000,
      );

      expect(toolCalls).toBeGreaterThanOrEqual(2);
      const continuedRequests = server.getWorkRequests();
      expect(continuedRequests).toHaveLength(5);
      expect(JSON.stringify(continuedRequests[4]?.messages)).toContain('provider_unavailable');

      const resourceFrames = tui.markScreen();
      await submitUserMessage(tui, server, 'read the available MCP documentation resource', {
        delayMs: 20,
        timeout: 15_000,
      });
      const approved = new Set<string>();
      await waitForCondition(
        () => {
          const screen = tui!.viewport();
          if (screen.includes('RESOURCE_TAIL:')) return true;
          const pending = screen.match(
            /(mcp\.(?:connect|source\.connection|resources\.(?:list|read)))\s+[a-f0-9-]{36}/,
          );
          if (pending && screen.includes('仅此次') && !approved.has(pending[0])) {
            approved.add(pending[0]);
            tui!.write('\r');
          }
          return false;
        },
        'resource read with ordinary MCP approvals',
        14000,
      ).catch((error) => {
        throw new Error(tui!.viewport(), { cause: error });
      });
      const resourceConversation = tui.screenFramesSince(resourceFrames).join('\n');
      expect(resourceConversation).toContain('Listed MCP resources');
      expect(resourceConversation).not.toContain('connection_ref');
      expect(resourceConversation).not.toContain('resourceRef');
      expect(resourceConversation).toContain('docs://langgraph/overview');
      expect(resourceConversation).not.toContain(
        'LangGraph resource content from MCP resources/read.',
      );
      const resourceRequests = server.getWorkRequests();
      expect(resourceRequests).toHaveLength(9);
      expect(JSON.stringify(resourceRequests[8]?.messages)).toContain(
        'LangGraph resource content from MCP resources/read.',
      );
      expect(resourceReads).toBe(1);

      await submitUserMessage(tui, server, 'try a missing MCP resource and continue', {
        delayMs: 20,
        timeout: 15_000,
      });
      await waitForText(
        () => tui!.outputSinceLastAction(),
        'RESOURCE_FAILURE_RECOVERED: the conversation continued after the read error.',
        20_000,
      );
      const failureRequests = server.getWorkRequests();
      expect(failureRequests).toHaveLength(11);
      {
        using records = new Database(workspace.databasePath, { readonly: true });
        expect(
          records
            .query(
              "SELECT state, dispatched FROM execution WHERE call_id='read-missing-mcp-resource' AND kind='tool'",
            )
            .all(),
        ).toEqual([{ state: 'failed', dispatched: 0 }]);
      }
      expect(JSON.stringify(failureRequests[10]?.messages)).toContain(
        'This request was not executed.',
      );
      expect(resourceReads).toBe(1);

      // Restore the original transport failure separately from the known isError
      // result above: a dispatched HTTP500 cannot prove that the remote effect
      // did not happen, so it must not be fed to another Model as a safe retry.
      const failureFrames = tui.markScreen();
      transportFailure = true;
      const beforeFailure = toolCalls;
      const prompt = 'retain the original MCP HTTP500 uncertainty without retry';
      await submitUserMessage(tui, server, prompt, { delayMs: 20, timeout: 15_000 });
      await approveRemote(tui, remoteId);
      await waitForCondition(
        () => {
          const observation = observePersistedTurnEvents(workspace!, prompt);
          if (observation.status !== 'ready' || !observation.value) return false;
          using db = new Database(workspace!.databasePath, { readonly: true });
          const run = db
            .query<{ is_active: number }, [string, string]>(
              'SELECT is_active FROM run WHERE id=? AND session_id=?',
            )
            .get(observation.value.turnId, observation.value.threadId);
          return run?.is_active === 0;
        },
        'the original HTTP500 Run reports uncertainty without a second remote call',
        15_000,
      );
      const observation = observePersistedTurnEvents(workspace, prompt);
      expect(observation.status).toBe('ready');
      if (observation.status !== 'ready' || !observation.value)
        throw Error('http500_original_run_missing');
      using db = new Database(workspace.databasePath, { readonly: true });
      const actual = db
        .query<{ state: string; result_json: string; dispatched: number }, [string, string]>(
          `
      SELECT e.state,e.result_json,e.dispatched FROM execution e JOIN run r ON r.id=e.run_id
      WHERE e.run_id=? AND e.session_id=? AND e.call_id='call-http500-mcp-tool' AND e.kind='tool'
        AND e.origin_store_id=r.origin_store_id AND e.root_work_command_id=r.root_work_command_id
        AND e.root_work_seq=r.root_work_seq
    `,
        )
        .all(observation.value.turnId, observation.value.threadId);
      expect(actual).toHaveLength(1);
      expect(actual[0]!.state).toBe('outcome_unknown');
      expect(actual[0]!.dispatched).toBe(1);
      expect(JSON.parse(actual[0]!.result_json)).toMatchObject({ outcome: 'outcome_unknown' });
      expect(failedTransportCalls).toBe(1);
      expect(toolCalls).toBe(beforeFailure + 1);
      expect(server.getWorkRequestCount()).toBe(13);
      await waitForText(
        () => tui!.viewport(),
        'The remote outcome is unverified. I did not repeat the call.',
        5_000,
      );
      expect(tui.screenFramesSince(failureFrames).join('\n')).toContain(
        'Outcome unknown; original work remains unverified.',
      );
      expect(server.getWorkRequestCount()).toBe(13);
      expect(failedTransportCalls).toBe(1);
    },
    process.platform === 'win32' ? 150_000 : 40_000,
  );
});

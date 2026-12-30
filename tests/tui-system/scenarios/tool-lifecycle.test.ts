/**
 * PTY System Test — 工具全生命周期 / Tool Full Lifecycle
 *
 * 每种工具类型一个综合性测试，覆盖完整交互链路：
 * 1. 中断状态正确显示（options / 审批选项 / plan review 操作条）
 * 2. 消息渲染顺序正确（model text → tool_card → interrupt）
 * 3. 用户确认后工具状态更新
 * 4. 无重复中断弹框（resume 重放去重验证）
 * 5. 交互完成后模型继续运行
 *
 * One comprehensive test per tool type, covering the full interaction:
 * 1. Interrupt block renders correctly
 * 2. Correct rendering order (model text → tool_card → interrupt)
 * 3. Tool status updates after user confirmation
 * 4. No duplicate interrupt blocks (resume replay dedup)
 * 5. Model continues after interaction completes
 */

import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { assertCurrentPlanCompletion, currentPlanWorkResponses } from '../harness/current-plan';
import { cleanupTuiSystemFixtures } from '../harness/fixture-lifecycle';
import { createMockModelServer, parseDraftSavedPlan } from '../harness/fixtures';
import { submitCommand, submitUserMessage } from '../harness/input-helpers';
import { type PtyProcess, spawnReadyTui, waitForTuiReady } from '../harness/pty-process';
import {
  assertOrder,
  screenContains,
  stripAnsi,
  waitForCondition,
  waitForText,
} from '../harness/terminal-screen';
import {
  createTestWorkspace,
  observePersistedTurnEvents,
  readPersistedPlanArtifacts,
  requirePersistedRuntimeReady,
} from '../harness/test-workspace';

const TIMEOUT = 45000;

// ────────────────────────────────────────────────────────────────
// ask_user 全生命周期 / ask_user full lifecycle
// ────────────────────────────────────────────────────────────────

describe('TUI PTY System — Tool Lifecycle: ask_user', () => {
  let tui: PtyProcess;
  let server: ReturnType<typeof createMockModelServer>;
  let workspace: ReturnType<typeof createTestWorkspace>;

  beforeAll(async () => {
    server = createMockModelServer();
    workspace = createTestWorkspace();
    server.setResponses([
      {
        message: {
          content: 'Let me ask you something.',
          tool_calls: [
            {
              id: 'call_ask',
              name: 'ask_user',
              args: {
                questions: [
                  {
                    question: 'What is your favorite color?',
                    options: [
                      {
                        label: 'Blue',
                        description: 'Choose a calm primary color.',
                      },
                      {
                        label: 'Red',
                        description: 'Choose a warm primary color.',
                      },
                      { label: 'Green', description: 'Choose a natural color.' },
                    ],
                  },
                ],
              },
            },
          ],
        },
      },
      {
        expectedRequest: {
          toolResults: [{ toolCallId: 'call_ask', contentIncludes: ['Blue'] }],
        },
        message: { content: 'Got it! Your favorite color is blue.' },
      },
    ]);

    tui = await spawnReadyTui({ cols: 120, rows: 40, mockServer: server, workspace });
  });

  afterAll(async () => {
    await cleanupTuiSystemFixtures({ tuis: [tui], mockServers: [server], workspaces: [workspace] });
  });

  test(
    'full lifecycle: interrupt → confirm → no duplicate, model continues',
    async () => {
      // ── 1. 触发 ask_user / Trigger ask_user ──
      await submitUserMessage(tui, server, 'Ask me a question', { timeout: 15000 });

      // The question text may first appear in the started ask_user Tool Card.
      // Wait for the last option that proves the interactive footer is complete.
      await waitForText(() => tui.viewport(), 'Red', 15000);

      // ── 2. 验证中断显示 / Verify interrupt display ──
      let output = tui.viewport();
      expect(screenContains(output, 'What is your favorite color?')).toBe(true);
      expect(screenContains(output, 'Blue')).toBe(true);
      expect(screenContains(output, 'Red')).toBe(true);

      // ── 3. 验证渲染顺序：模型文字在问题选项之前 / Verify order: text before question ──
      const order = assertOrder(output, 'Let me ask you something', 'What is your favorite color?');
      expect(order.pass).toBe(true);

      // Current question contract keeps recommendations unselected until the user chooses.
      tui.write('\x1b[B');
      await tui.settleScreen();
      tui.write('\r');
      await waitForText(() => tui.outputSinceLastAction(), 'Got it!', 15000);

      output = tui.viewport();

      // ── 5. 验证模型继续运行（有重复中断就会卡住）/ Verify model continues (duplicate interrupt would block) ──
      expect(screenContains(output, 'Got it!')).toBe(true);
      // TUI prompt 恢复 / TUI recovered
      expect(screenContains(output, '❯')).toBe(true);
    },
    TIMEOUT,
  );
});

// ────────────────────────────────────────────────────────────────
// write_plan 渲染 / write_plan rendering
// ────────────────────────────────────────────────────────────────
// The full write_plan → review → approve → complete flow is exercised below.
// The request-aware mock resolver binds submit to the real draft_saved
// Artifact identity instead of predicting the generated plan ID.

describe('TUI PTY System — Tool Lifecycle: write_plan', () => {
  let tui: PtyProcess;
  let server: ReturnType<typeof createMockModelServer>;
  let workspace: ReturnType<typeof createTestWorkspace>;

  beforeAll(async () => {
    server = createMockModelServer();
    workspace = createTestWorkspace();
    server.setResponses([
      {
        message: {
          content: 'Let me draft a plan for you.',
          tool_calls: [
            {
              id: 'call_write',
              name: 'write_plan',
              args: {
                title: 'Lifecycle Test Plan',
                body_markdown: 'Verify plan lifecycle rendering in the TUI.',
                steps: [
                  { id: 'step-1', title: 'Step 1: Do something' },
                  { id: 'step-2', title: 'Step 2: Verify' },
                ],
              },
            },
          ],
        },
      },
      {
        response(request) {
          const result = request.messages.find(
            (message) => message.role === 'tool' && message.tool_call_id === 'call_write',
          );
          const { plan_id, version, structural_digest } = parseDraftSavedPlan(result?.content);
          return {
            expectedRequest: {
              toolResults: [{ toolCallId: 'call_write', contentIncludes: ['"planId"'] }],
            },
            message: {
              content: 'Draft saved! Ready for review.',
              tool_calls: [
                {
                  id: 'call_submit',
                  name: 'write_plan',
                  args: { action: 'submit', plan_id, version, structural_digest },
                },
              ],
            },
          };
        },
      },
      ...currentPlanWorkResponses('call_submit', ['step-1', 'step-2']),
      {
        expectedRequest: {
          toolResults: [
            { toolCallId: 'call_submit-progress-1', contentIncludes: ['"completePlan":true'] },
          ],
        },
        message: { content: 'Lifecycle plan completed.' },
      },
    ]);

    tui = await spawnReadyTui({ cols: 120, rows: 40, mockServer: server, workspace });
  });

  afterAll(async () => {
    await cleanupTuiSystemFixtures({ tuis: [tui], mockServers: [server], workspaces: [workspace] });
  });

  test(
    'write_plan renders plan content in planning phase',
    async () => {
      // Enter planning phase
      await submitCommand(tui, '/plan');
      await waitForText(() => tui.viewport(), 'Shift+Tab 退出计划模式', 15000);
      await waitForTuiReady(tui);
      await submitUserMessage(tui, server, 'Draft a lifecycle plan', { timeout: 15000 });

      // Wait for follow-up text
      await waitForText(() => tui.outputSinceLastAction(), 'Draft saved', 15000);
      await waitForText(() => tui.viewport(), '批准此计划', 15_000);
      tui.write('\x1b[B');
      await waitForText(() => tui.viewport(), '❯ 1. 批准此计划', 5_000);
      tui.write('\r');
      await waitForText(() => tui.viewport(), 'Lifecycle plan completed.', 15_000);
      await assertCurrentPlanCompletion(workspace, 'Draft a lifecycle plan', server);

      const output = tui.viewport();
      const clean = stripAnsi(output);
      console.log('  output after write_plan:', clean.slice(-2000));

      // Plan content visible
      expect(clean.includes('Lifecycle Test Plan')).toBe(true);

      const artifacts = readPersistedPlanArtifacts(workspace);
      expect(artifacts).toHaveLength(1);
      expect(artifacts[0]!.version).toBe(1);
      expect(artifacts[0]!.title).toBe('Lifecycle Test Plan');
      expect(artifacts[0]!.content).toContain('Verify plan lifecycle rendering in the TUI.');
      expect(JSON.stringify(artifacts[0]!.steps)).toContain('"id":"step-1"');
      expect(JSON.stringify(artifacts[0]!.steps)).toContain('"title":"Step 2: Verify"');

      // The review overlay was observed and accepted above; it must close before idle.
      expect(clean.includes('方案审核')).toBe(false);

      // TUI back to idle
      expect(clean.includes('❯')).toBe(true);
    },
    TIMEOUT,
  );
});

// ────────────────────────────────────────────────────────────────
// approval 全生命周期 / approval full lifecycle
// ────────────────────────────────────────────────────────────────

describe('TUI PTY System — Tool Lifecycle: approval', () => {
  let tui: PtyProcess;
  let server: ReturnType<typeof createMockModelServer>;
  let workspace: ReturnType<typeof createTestWorkspace>;
  let externalFile: string;

  beforeAll(async () => {
    server = createMockModelServer();
    workspace = createTestWorkspace({
      files: { 'README.md': 'Independent safe search fixture.\n' },
      configOverrides: {
        interactionMode: 'accept_edits',
      },
    });
    externalFile = join(workspace.home, 'tool-lifecycle-rejected.txt');
    server.setResponses([
      {
        message: {
          content: 'I will write the requested file.',
          tool_calls: [
            {
              id: 'call_write_external',
              name: 'write_file',
              args: {
                path: externalFile,
                content: 'This external write must be rejected.',
              },
            },
            {
              id: 'call_search_sibling',
              name: 'shell_execute',
              args: { command: "rg --files -g '*.md' ." },
            },
          ],
        },
      },
      {
        expectedRequest: {
          toolResults: [
            {
              toolCallId: 'call_write_external',
              contentIncludes: ['The user denied this request. It was not executed.'],
            },
            {
              toolCallId: 'call_search_sibling',
              contentIncludes: ['"exit_code":0', '"status":"succeeded"', 'README.md'],
            },
          ],
        },
        message: {
          content: 'WRITE_DENIED_SAFE_SEARCH_DONE: write refused; safe search completed.',
        },
      },
    ]);

    tui = await spawnReadyTui({ cols: 120, rows: 40, mockServer: server, workspace });
  });

  afterAll(async () => {
    await cleanupTuiSystemFixtures({ tuis: [tui], mockServers: [server], workspaces: [workspace] });
  });

  test(
    'full lifecycle: deny only the original write; independent search and model continue',
    async () => {
      // ── 1. 触发审批 / Trigger approval ──
      await submitUserMessage(tui, server, 'Make a directory', { timeout: 15000 });

      // Wait for the complete interactive modal, not merely its first
      // incrementally rendered option, before inspecting it or sending input.
      await waitForCondition(
        () => {
          const viewport = tui.viewport();
          return (
            screenContains(viewport, '工具授权') &&
            screenContains(viewport, '❯ 允许一次') &&
            screenContains(viewport, '拒绝') &&
            screenContains(viewport, '↑↓ 导航  Enter 确认  Esc 取消')
          );
        },
        'complete approval modal to become interactive',
        15000,
      );

      // ── 2. 验证中断显示 / Verify interrupt display ──
      let output = tui.viewport();
      expect(screenContains(output, '工具授权')).toBe(true);
      expect(screenContains(output, '允许一次')).toBe(true);
      expect(screenContains(output, '拒绝')).toBe(true);
      expect(screenContains(output, '[接受编辑]')).toBe(false);

      // ── 3. 验证渲染顺序：模型文字在审批块之前 / Verify order: text before approval ──
      const order = assertOrder(tui.scrollback(), 'I will write the requested file', '工具授权');
      expect(order.pass, `${order.detail}\n${stripAnsi(tui.scrollback())}`).toBe(true);

      expect(existsSync(externalFile)).toBe(false);
      {
        using database = new Database(workspace.databasePath, { readonly: true });
        expect(
          database
            .query(
              "SELECT dispatched FROM execution WHERE kind='tool' AND call_id='call_write_external'",
            )
            .all(),
        ).toEqual([{ dispatched: 0 }]);
      }

      // ── 4. 拒绝：导航到 Deny 确认 / Deny: navigate to Deny and confirm ──
      tui.write('\x1b[B');
      await waitForText(() => tui.viewport(), '❯ 允许后续执行', 5000);
      tui.write('\x1b[B');
      await waitForText(() => tui.viewport(), '❯ 拒绝', 5000);
      const rejectionFrames = tui.markScreen();
      tui.write('\r');
      await waitForCondition(
        () => {
          const observation = observePersistedTurnEvents(workspace, 'Make a directory');
          if (observation.status !== 'ready' || !observation.value) return false;
          return observation.value.events.some(
            (event) => event.type === 'run.finished' && event.status === 'completed',
          );
        },
        'denial and independent search completion to settle the original Run',
        15_000,
      );
      await waitForText(() => tui.outputSinceLastAction(), 'WRITE_DENIED_SAFE_SEARCH_DONE', 15_000);
      await waitForTuiReady(tui);
      await waitForCondition(
        () => /●\s*Write/u.test(stripAnsi(tui.screenFramesSince(rejectionFrames).join('\n'))),
        'rejected tool card to appear after durable settlement',
        15_000,
      );

      output = tui.viewport();
      const afterRejection = tui.screenFramesSince(rejectionFrames).join('\n');
      console.log('  output after approval rejection:', stripAnsi(afterRejection).slice(-2000));

      // Denial is scoped to this exact write. Its independent sibling keeps
      // its own permission and both original results enter the next Model.
      // The approval stays visible only while its original answer is in flight.
      expect(screenContains(tui.viewport(), '工具授权')).toBe(false);
      expect(screenContains(tui.viewport(), 'WRITE_DENIED_SAFE_SEARCH_DONE')).toBe(true);
      expect(/●\s*Write/u.test(stripAnsi(afterRejection))).toBe(true);
      expect(screenContains(afterRejection, 'tool-lifecycle-rejected.txt')).toBe(true);
      expect(screenContains(afterRejection, 'Tool approval rejected by user.')).toBe(true);
      expect(screenContains(afterRejection, 'Tool execution rejected.')).toBe(false);
      expect(screenContains(afterRejection, 'Command not run: approval rejected.')).toBe(false);
      expect(screenContains(afterRejection, 'Bash Ran: rg --files')).toBe(true);
      expect(screenContains(afterRejection, 'README.md')).toBe(true);
      expect(screenContains(afterRejection, 'exit: 0')).toBe(true);
      expect(screenContains(tui.viewport(), '❯')).toBe(true);
      expect(existsSync(externalFile)).toBe(false);

      const observed = requirePersistedRuntimeReady(
        observePersistedTurnEvents(workspace, 'Make a directory'),
      );
      expect(observed).toBeDefined();
      const toolRejectedIndex = observed!.events.findIndex(
        (event) =>
          event.type === 'execution.finished' &&
          event.kind === 'tool' &&
          event.callId === 'call_write_external' &&
          event.status === 'failed' &&
          (event.result as { content?: unknown } | null)?.content === 'approval_denied',
      );
      const rejectedTool = observed!.events[toolRejectedIndex];
      const rejectionIndex = observed!.events.findIndex(
        (event) =>
          event.type === 'interaction.answered' && event.executionId === rejectedTool?.executionId,
      );
      const completedIndex = observed!.events.findIndex(
        (event) => event.type === 'run.finished' && event.status === 'completed',
      );
      const siblingCompletedIndex = observed!.events.findIndex(
        (event) =>
          event.type === 'execution.finished' &&
          event.kind === 'tool' &&
          event.callId === 'call_search_sibling' &&
          event.status === 'succeeded',
      );
      expect(rejectionIndex).toBeGreaterThanOrEqual(0);
      expect(toolRejectedIndex).toBeGreaterThan(rejectionIndex);
      expect(siblingCompletedIndex).toBeGreaterThanOrEqual(0);
      expect(completedIndex).toBeGreaterThan(toolRejectedIndex);
      expect(completedIndex).toBeGreaterThan(siblingCompletedIndex);
      expect(
        observed!.events.some(
          (event) =>
            event.type === 'execution.dispatching' &&
            event.executionId === rejectedTool?.executionId,
        ),
      ).toBe(false);
      const continuationModels = observed!.events.filter(
        (event, index) =>
          index > Math.max(toolRejectedIndex, siblingCompletedIndex) &&
          event.type === 'execution.planned' &&
          event.kind === 'model',
      );
      expect(continuationModels).toHaveLength(1);
      expect(server.getWorkRequestCount()).toBe(2);
      using database = new Database(workspace.databasePath, { readonly: true });
      expect(
        database
          .query(
            "SELECT adapter_id,call_id,state,dispatched FROM execution WHERE kind='tool' ORDER BY call_id",
          )
          .all(),
      ).toEqual([
        {
          adapter_id: 'shell.execute',
          call_id: 'call_search_sibling',
          state: 'succeeded',
          dispatched: 1,
        },
        {
          adapter_id: 'files.write',
          call_id: 'call_write_external',
          state: 'failed',
          dispatched: 0,
        },
      ]);
      expect(
        database
          .query(
            "SELECT i.state,json_extract(i.answer_json,'$.decision') AS decision,i.accepted_decision_revision FROM interaction i JOIN execution e ON e.id=i.execution_id WHERE e.call_id='call_write_external'",
          )
          .all(),
      ).toEqual([{ state: 'answered', decision: 'deny', accepted_decision_revision: null }]);
    },
    TIMEOUT,
  );
});

// ────────────────────────────────────────────────────────────────
// 自动放行工具 / Auto-approved tool (no interrupt)
// ────────────────────────────────────────────────────────────────

describe('TUI PTY System — Tool Lifecycle: auto-approved', () => {
  let tui: PtyProcess;
  let server: ReturnType<typeof createMockModelServer>;
  let workspace: ReturnType<typeof createTestWorkspace>;

  beforeAll(async () => {
    server = createMockModelServer();
    workspace = createTestWorkspace({ files: { 'fixture.ts': 'export const marker = true;\n' } });
    server.setResponses([
      {
        message: {
          content: 'Let me search for files.',
          tool_calls: [
            { id: 'call_search', name: 'shell_execute', args: { command: "rg --files -g '*.ts'" } },
          ],
        },
      },
      {
        expectedRequest: {
          toolResults: [{ toolCallId: 'call_search', contentIncludes: ['fixture.ts'] }],
        },
        message: { content: 'Search complete.' },
      },
    ]);

    tui = await spawnReadyTui({ cols: 120, rows: 40, mockServer: server, workspace });
  });

  afterAll(async () => {
    await cleanupTuiSystemFixtures({ tuis: [tui], mockServers: [server], workspaces: [workspace] });
  });

  test(
    'full lifecycle: no interrupt, tool auto-executes, model continues',
    async () => {
      // ── 1. 触发自动放行工具 / Trigger auto-approved tool ──
      await submitUserMessage(tui, server, 'Search for ts files', { timeout: 15000 });

      // 等工具执行完成 + 模型继续 / Wait for tool + model continuation
      await waitForText(() => tui.outputSinceLastAction(), 'Search complete', 15000);

      const output = tui.viewport();

      // ── 2. 验证无审批块出现 / Verify no approval block ──
      expect(screenContains(output, '工具授权')).toBe(false);

      // ── 3. 验证渲染顺序：模型文字在工具之前 / Verify order: text before tool ──
      const order = assertOrder(output, 'Let me search for files', 'Search complete');
      expect(order.pass).toBe(true);

      // ── 4. 验证正常恢复 / Verify normal recovery ──
      expect(screenContains(output, '❯')).toBe(true);
    },
    TIMEOUT,
  );
});

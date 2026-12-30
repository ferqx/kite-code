import { fixtureReviewRequest } from '../../fixtures/authorization-review-request';
import { publicAgentResponses } from '../harness/public-agent-responses';
/**
 * PTY System Test — Sub-agent External Write Approval
 *
 * Verifies that when a sub-agent attempts to write a file outside the workspace
 * (an absolute path outside the workspace), the approval flow is triggered correctly:
 *   1. Main agent spawns a general sub-agent via the task tool
 *   2. Sub-agent attempts write_file with an absolute path
 *   3. Approval dialog appears for the external write
 *   4. User approves → tool executes → sub-agent continues → completes
 *
 * Original Model fixtures are translated to the current public Tool contracts.
 * The production Service owns task.spawn, the child Run and its scoped
 * permission intersection; the PTY and actual durable receipts prove the journey.
 */

import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanupTuiSystemFixtures } from '../harness/fixture-lifecycle';
import {
  createMockModelServer,
  type MockChatRequest,
  type MockResponse,
} from '../harness/fixtures';
import {
  activateSessionSearch,
  submitCommand,
  submitCurrentInput,
  submitUserMessage,
  submitUserMessageForDeferredDelivery,
  typeText,
} from '../harness/input-helpers';
import { createTuiSystemJourney, TUI_SYSTEM_JOURNEY_TEST_TIMEOUT_MS } from '../harness/journey';
import { type PtyProcess, spawnReadyTui, waitForTuiReady } from '../harness/pty-process';
import {
  screenContains,
  screenHasSessionRow,
  stripAnsi,
  waitForCondition,
  waitForOutputQuiescence,
  waitForText,
} from '../harness/terminal-screen';
import {
  createTestWorkspace,
  observePersistedSessionSummaries,
  observePersistedTurnEvents,
  requirePersistedRuntimeReady,
} from '../harness/test-workspace';

// Explicit original workload; V1.3 D17 retired hidden cumulative child step limits.
const EXPLORATION_FIXTURE_READS = 12;
const TIMEOUT = 30000;

async function focusChildApproval(tui: PtyProcess) {
  await waitForText(() => tui.viewport(), '等待你的批准', 15_000);
  tui.write('\x02');
  await waitForText(() => tui.viewport(), '待决卡片 · 1', 5_000);
  await waitForText(() => tui.viewport(), 'files.write · ', 5_000);
  await tui.settleScreen();
  const selectorFrame = tui.viewport();
  tui.write('\r');
  await waitForText(() => tui.viewport(), '工具授权', 5_000);
  return selectorFrame;
}

for (const mode of ['accept_edits', 'auto'] as const)
  describe(`TUI PTY System — Sub-agent External Write Approval ${mode}`, () => {
    const journey = createTuiSystemJourney();
    const step = journey.step;
    let tui: PtyProcess;
    let server: ReturnType<typeof createMockModelServer>;
    let workspace: ReturnType<typeof createTestWorkspace>;
    let externalFile: string;
    const reviews: string[] = [];

    beforeAll(async () => {
      server = createMockModelServer();
      workspace = createTestWorkspace({
        configOverrides: {
          interactionMode: mode,
        },
      });
      externalFile = join(workspace.home, 'external-subagent-write.txt');

      // Response sequence:
      // #1: Main agent → dispatches a general sub-agent (task tool)
      // #2: Sub-agent → attempts write_file with absolute path (triggers approval)
      // #3: Sub-agent after approval → summary
      // #4: Main agent after sub-agent completes → final response
      const work = publicAgentResponses(workspace, [
        {
          message: {
            content: 'I will dispatch a sub-agent to test external file write authorization.',
            tool_calls: [
              {
                id: 'call_spawn_subagent',
                name: 'spawn_agent',
                args: {
                  task_name: 'Write external test file',
                  message: `Write a test file at ${externalFile} with content "Test: sub-agent external write". Report whether the write succeeded or was blocked.`,
                },
              },
            ],
          },
        },
        {
          message: {
            content: 'I will write the test file.',
            tool_calls: [
              {
                id: 'call_subagent_write',
                name: 'write_file',
                args: {
                  path: externalFile,
                  content: 'Test: sub-agent external write',
                },
              },
            ],
          },
        },
        {
          // Keep the resumed child alive long enough to assert that the local
          // approval acknowledgement updates its card before the next model
          // response or durable child progress can do so incidentally.
          delay: 750,
          expectedRequest: {
            toolResults: [
              {
                toolCallId: 'call_subagent_write',
                contentIncludes: ['external-subagent-write.txt'],
              },
            ],
          },
          message: {
            content: 'The write succeeded after approval.',
          },
        },
        {
          expectedRequest: {
            toolResults: [
              { toolCallId: 'call_spawn_subagent', contentIncludes: ['write succeeded'] },
            ],
          },
          message: {
            content: 'Sub-agent completed successfully.',
          },
        },
      ]);
      let cursor = 0;
      server.setResponses(
        mode === 'accept_edits'
          ? work
          : Array.from({ length: work.length + 2 }, () => ({
              async response(request: MockChatRequest) {
                const packet = request.messages.filter((m) => m.role === 'user').at(-1)?.content;
                if (typeof packet === 'string' && packet.startsWith('Recorded events\n')) {
                  const action = JSON.parse(packet.split('\n').at(-1)!);
                  expect(action.domain).toBe('delegation');
                  expect(action.operation).toBe('task.spawn');
                  reviews.push(action.operation);
                  return {
                    message: {
                      content: JSON.stringify({
                        review: {
                          risk: 'medium',
                          authorization: 'high',
                          scope: 'within',
                          prerequisite: 'none',
                          reason: 'The named child has been assigned this file.',
                        },
                      }),
                    },
                  };
                }
                const operation = fixtureReviewRequest(packet);
                if (operation?.purpose === 'tool_action') {
                  expect(operation.domain).toBe('files');
                  expect(existsSync(externalFile)).toBe(false);
                  reviews.push(operation.domain);
                  return {
                    message: {
                      content: JSON.stringify({
                        risk: 'medium',
                        authorization: 'high',
                        prohibited: false,
                        scopeMatch: 'matched',
                        reason: 'The assigned target is an ordinary test file.',
                        recommendation: 'Check the result.',
                      }),
                    },
                  };
                }
                return work[cursor++]!.response!(request);
              },
            })),
      );
      tui = await spawnReadyTui({ cols: 120, rows: 40, mockServer: server, workspace });
    });

    afterAll(async () => {
      await cleanupTuiSystemFixtures({
        tuis: [tui],
        mockServers: [server],
        workspaces: [workspace],
      });
    });

    step(
      'sub-agent external write triggers approval dialog, approve → tool executes → completes',
      async () => {
        const pending = tui.markScreen();
        await submitUserMessage(tui, server, 'Test subagent external file write authorization', {
          timeout: 15000,
        });

        if (mode === 'auto') {
          await waitForText(() => tui.viewport(), 'Sub-agent completed successfully.', TIMEOUT);
          await waitForCondition(
            () =>
              !screenContains(tui.viewport(), 'Working') &&
              screenContains(tui.viewport(), 'Sub-agent completed successfully.'),
            'the completed parent to return to idle',
          );
          await waitForOutputQuiescence(() => tui.outputSinceLastAction(), 5000, 300);
          expect(reviews).toEqual(['task.spawn', 'files']);
          expect(
            tui.screenFramesSince(pending).some((frame) => /等待你的批准|工具授权/.test(frame)),
          ).toBe(false);
          using database = new Database(workspace.databasePath, { readonly: true });
          expect(database.query("SELECT id FROM interaction WHERE kind='approval'").all()).toEqual(
            [],
          );
          expect(
            database.query("SELECT state FROM execution WHERE call_id='call_subagent_write'").all(),
          ).toEqual([{ state: 'succeeded' }]);
          return;
        }
        const selectorFrame = await focusChildApproval(tui);
        await waitForText(() => tui.viewport(), '工具授权', TIMEOUT);
        await waitForText(() => tui.viewport(), 'files.write', TIMEOUT);
        await waitForText(() => tui.viewport(), externalFile, TIMEOUT);

        const beforeApprove = tui.viewport();
        const clean = stripAnsi(beforeApprove);
        console.log('  output during approval:', clean.slice(-2000));

        // Verify approval dialog content
        expect(screenContains(beforeApprove, '工具授权')).toBe(true);
        expect(screenContains(beforeApprove, '人工审批')).toBe(false);
        expect(screenContains(beforeApprove, '人工审批队列')).toBe(false);
        expect(screenContains(beforeApprove, '代次')).toBe(false);
        // The approval surface shows the bounded original command, including
        // its concrete target, while authority remains bound to the closed
        // interaction identity rather than reconstructed from this text.
        expect(externalFile.startsWith(workspace.workspace)).toBe(false);
        expect(screenContains(beforeApprove, 'files.write')).toBe(true);
        expect(screenContains(beforeApprove, '❯ 允许一次')).toBe(true);
        expect(screenContains(beforeApprove, '本任务内')).toBe(false);
        expect(screenContains(beforeApprove, '允许后续执行')).toBe(true);
        const frames = tui.screenFramesSince(pending);
        const waiting = frames.findIndex((frame) => frame.includes('等待你的批准'));
        const picker = frames.findIndex((frame) => frame.includes('待决卡片 · 1'));
        const modal = frames.findIndex((frame) => frame.includes('工具授权'));
        expect(waiting).toBeGreaterThanOrEqual(0);
        expect(picker).toBeGreaterThan(waiting);
        expect(modal).toBeGreaterThan(picker);
        expect(frames[waiting]).toContain('❯');
        expect(frames.filter((frame) => (frame.match(/工具授权/g) ?? []).length > 1)).toEqual([]);
        console.log('Child card directory:', stripAnsi(selectorFrame));
        expect(screenContains(beforeApprove, 'external-subagent-write')).toBe(true);
        expect(screenContains(beforeApprove, externalFile)).toBe(true);
        expect(existsSync(externalFile)).toBe(false);

        // Measure the actual external effect separately from UI acknowledgement.
        const approvalSubmittedAt = performance.now();
        tui.write('\r');
        await waitForCondition(
          () => existsSync(externalFile),
          'approved child write to reach the filesystem',
          TIMEOUT,
          10,
        );
        const approvalToEffectMs = Math.round(performance.now() - approvalSubmittedAt);
        expect(readFileSync(externalFile, 'utf8')).toContain('Test: sub-agent external write');
        const persisted = requirePersistedRuntimeReady(
          observePersistedTurnEvents(workspace, 'Test subagent external file write authorization'),
        );
        expect(persisted).toBeDefined();
        const database = new Database(workspace.databasePath, { readonly: true });
        try {
          expect(
            database.query("SELECT id FROM command WHERE kind='authorization.check'").all(),
          ).toEqual([]);
          const owner = database
            .query<
              {
                id: string;
                kind: string;
                call_id: string;
                session_id: string;
                root_session_id: string;
                parent_execution_id: string;
                state: string;
                answer_json: string;
                accepted_decision_revision: number;
                granted: number;
                started: number;
              },
              [string]
            >(`SELECT e.id,e.kind,e.call_id,e.session_id,e.root_session_id,e.parent_execution_id,
          e.state,i.answer_json,i.accepted_decision_revision,
          (SELECT MIN(cursor) FROM change_event WHERE object_id=i.id AND scope_session_id=e.session_id AND type='interaction.answered') AS granted,
          (SELECT MIN(cursor) FROM change_event WHERE object_id=e.id AND scope_session_id=e.session_id AND type='execution.dispatching') AS started
          FROM execution e JOIN interaction i ON i.execution_id=e.id AND i.session_id=e.session_id
          WHERE e.call_id=? AND i.kind='approval'`)
            .get('call_subagent_write');
          expect(owner).toBeDefined();
          expect(owner!.granted).toBeGreaterThanOrEqual(0);
          expect(owner).toEqual(
            expect.objectContaining({ kind: 'tool', call_id: 'call_subagent_write' }),
          );
          expect(owner!.session_id).not.toBe(owner!.root_session_id);
          expect(selectorFrame).not.toContain(owner!.session_id);
          expect(selectorFrame).toContain('external-subagent-write.txt');
          expect(beforeApprove).not.toContain(owner!.session_id);
          expect(owner!.root_session_id).toBe(persisted!.threadId);
          expect(owner!.parent_execution_id).toBeTruthy();
          expect(JSON.parse(owner!.answer_json)).toMatchObject({
            kind: 'approval',
            decision: 'approve',
            optionId: 'once',
          });
          expect(owner!.accepted_decision_revision).toBeGreaterThan(0);
          expect(owner!.started).toBeGreaterThan(owner!.granted);
          console.log(JSON.stringify({ approvalToEffectMs, originalChildApproval: owner }));
        } finally {
          database.close();
        }

        // The optimistic `approving` projection may be shorter than one Ink
        // frame.  Require the first canonical post-grant child state instead:
        // either the durable authorized queue acknowledgement or its immediate
        // running successor.
        const postGrantDiagnostic = setTimeout(
          () => console.log('post-grant viewport', stripAnsi(tui.viewport())),
          2500,
        );
        await waitForCondition(
          () => {
            const viewport = tui.viewport();
            return (
              !screenContains(viewport, '人工审批队列') &&
              !screenContains(viewport, '工具授权') &&
              (screenContains(viewport, '已授权 · 等待执行') || screenContains(viewport, '进行中'))
            );
          },
          'exact child approval to leave the human queue after its durable acknowledgement',
          TIMEOUT,
        );
        clearTimeout(postGrantDiagnostic);
        const acknowledged = tui.viewport();
        expect(screenContains(acknowledged, '人工审批队列')).toBe(false);
        expect(screenContains(acknowledged, '工具授权')).toBe(false);

        // After approval, the sub-agent should continue and complete
        await waitForText(
          () => tui.outputSinceLastAction(),
          'Sub-agent completed successfully.',
          TIMEOUT,
        );

        await waitForCondition(
          () =>
            !screenContains(tui.viewport(), 'Working') &&
            screenContains(tui.viewport(), 'Sub-agent completed successfully.'),
          'final child result and idle parent',
        );
        await tui.settleScreen();
        const afterApprove = tui.viewport();
        const clean2 = stripAnsi(afterApprove);
        console.log('  output after approval (last 2000 chars):', clean2.slice(-2000));

        // Verify the sub-agent completed
        expect(screenContains(afterApprove, 'Sub-agent completed successfully.')).toBe(true);
        expect(screenContains(afterApprove, '● Tool')).toBe(false);

        // TUI should recover — prompt visible
        expect(screenContains(afterApprove, '❯')).toBe(true);
      },
      TIMEOUT,
    );

    step(
      'external file was actually written after approval',
      async () => {
        expect(existsSync(externalFile)).toBe(true);
        const content = readFileSync(externalFile, 'utf8');
        expect(content).toContain('Test: sub-agent external write');
      },
      TIMEOUT,
    );
    if (mode === 'accept_edits')
      step(
        'reopen the approved root without an extra card or write',
        async () => {
          const turn = requirePersistedRuntimeReady(
            observePersistedTurnEvents(
              workspace,
              'Test subagent external file write authorization',
            ),
          )!;
          const target = requirePersistedRuntimeReady(
            observePersistedSessionSummaries(workspace),
          ).find((row) => row.threadId === turn.threadId)!;
          expect(target.name).toBeTruthy();
          server.assertComplete();
          const requests = server.getWorkRequestCount();
          await tui.killAndWait();
          server.setResponses([]);
          tui = await spawnReadyTui({ cols: 120, rows: 40, mockServer: server, workspace });
          await submitCommand(tui, '/resume');
          await waitForText(() => tui.viewport(), '会话列表');
          await activateSessionSearch(tui);
          await typeText(tui, target.name);
          await waitForCondition(
            () => screenHasSessionRow(tui.viewport(), target.name, { active: false }),
            'the same root Session',
          );
          tui.write('\x1b[B');
          await waitForCondition(
            () =>
              screenHasSessionRow(tui.viewport(), target.name, { selected: true, active: false }),
            'the original session to be selected',
          );
          const reopening = tui.markScreen();
          await submitCurrentInput(tui);
          await waitForText(() => tui.viewport(), 'Sub-agent completed successfully.');
          await waitForCondition(
            () =>
              !screenContains(tui.viewport(), 'Working') &&
              screenContains(tui.viewport(), 'Sub-agent completed successfully.'),
            'the completed parent to return to idle',
          );
          await waitForOutputQuiescence(() => tui.outputSinceLastAction(), 5000, 300);
          expect(
            tui.screenFramesSince(reopening).some((frame) => /等待你的批准|工具授权/.test(frame)),
          ).toBe(false);
          expect(tui.viewport().split('Sub-agent completed successfully.')).toHaveLength(2);
          expect(readFileSync(externalFile, 'utf8')).toBe('Test: sub-agent external write');
          expect(server.getWorkRequestCount()).toBe(requests);
          using database = new Database(workspace.databasePath, { readonly: true });
          expect(
            database.query("SELECT state FROM interaction WHERE kind='approval'").all(),
          ).toEqual([{ state: 'answered' }]);
          expect(
            database.query("SELECT state FROM execution WHERE call_id='call_subagent_write'").all(),
          ).toEqual([{ state: 'succeeded' }]);
          console.log('Restored approved root:', stripAnsi(tui.viewport()));
        },
        TIMEOUT,
      );
    test(
      'runs the complete external-write approval journey',
      () => journey.run(),
      TUI_SYSTEM_JOURNEY_TEST_TIMEOUT_MS,
    );
  });

describe('TUI PTY System — Sub-agent Approval Denial and Cancellation', () => {
  let tui: PtyProcess;
  let server: ReturnType<typeof createMockModelServer>;
  let workspace: ReturnType<typeof createTestWorkspace>;
  let externalFile: string;
  let cancelledResponses: MockResponse[];

  beforeEach(async () => {
    server = createMockModelServer();
    workspace = createTestWorkspace({
      configOverrides: {
        interactionMode: 'accept_edits',
      },
    });
    externalFile = join(workspace.home, 'cancelled-subagent-write.txt');

    // The child reaches the real approval boundary. Denial rejects only this
    // Tool; Ctrl+C cancels the root work and all attached child work.
    cancelledResponses = [
      {
        toolContinuation: 'aborted',
        message: {
          content: 'I will delegate the external write.',
          tool_calls: [
            {
              id: 'call_cancelled_child',
              name: 'spawn_agent',
              args: {
                task_name: 'Cancel child write',
                message: `Write a file at ${externalFile}. This operation will be cancelled by the user.`,
              },
            },
          ],
        },
      },
      {
        toolContinuation: 'aborted',
        message: {
          content: 'I will write the delegated file.',
          tool_calls: [
            {
              id: 'call_cancelled_child_write',
              name: 'write_file',
              args: {
                path: externalFile,
                content: 'must not be written',
              },
            },
          ],
        },
      },
    ];

    tui = await spawnReadyTui({ cols: 120, rows: 40, mockServer: server, workspace });
  });

  afterEach(async () => {
    await cleanupTuiSystemFixtures({ tuis: [tui], mockServers: [server], workspaces: [workspace] });
  });

  test.each(['reject', 'escape', 'ctrl-c'] as const)(
    'child approval %s leaves no manual approval or Working surface and never executes the tool',
    async (action) => {
      server.setResponses(
        publicAgentResponses(workspace, [
          ...cancelledResponses.map((response) => ({
            ...response,
            toolContinuation: action === 'ctrl-c' ? ('aborted' as const) : ('required' as const),
          })),
          ...(action === 'ctrl-c'
            ? []
            : [
                {
                  expectedRequest: {
                    toolResults: [
                      {
                        toolCallId: 'call_cancelled_child_write',
                        contentIncludes: ['The user denied this request.', 'not executed'],
                      },
                    ],
                  },
                  message: {
                    content: 'The requested write was denied; no external file was written.',
                  },
                },
                {
                  expectedRequest: {
                    toolResults: [
                      {
                        toolCallId: 'call_cancelled_child',
                        contentIncludes: ['write was denied', 'no external file was written'],
                      },
                    ],
                  },
                  message: {
                    content: 'The child respected the denial; no external file was written.',
                  },
                },
              ]),
        ]),
      );
      const prompt = `Cancel child approval with ${action}`;
      await submitUserMessage(tui, server, prompt, { timeout: 15_000 });
      await focusChildApproval(tui);
      await waitForCondition(
        () => {
          const viewport = tui.viewport();
          return (
            screenContains(viewport, '工具授权') &&
            screenContains(viewport, '❯ 允许一次') &&
            screenContains(viewport, '拒绝')
          );
        },
        'child approval modal to become interactive',
        15_000,
      );

      const approvalFrame = tui.viewport();
      expect(screenContains(approvalFrame, '工具授权')).toBe(true);
      expect(screenContains(approvalFrame, 'Working')).toBe(false);
      expect(screenContains(approvalFrame, 'cancelled-subagent-write')).toBe(true);
      const requestCountBeforeAction = server.getWorkRequestCount();
      expect(requestCountBeforeAction).toBe(3);
      expect(existsSync(externalFile)).toBe(false);
      using beforeDatabase = new Database(workspace.databasePath, { readonly: true });
      const beforeActionCursor = beforeDatabase
        .query<{ cursor: number }, []>('SELECT max(cursor) AS cursor FROM change_event')
        .get()!.cursor;

      if (action === 'reject') {
        tui.write('\x1b[B');
        await waitForText(() => tui.viewport(), '❯ 允许后续执行', 5000);
        expect(existsSync(externalFile)).toBe(false);
        tui.write('\x1b[B');
        await waitForText(() => tui.viewport(), '❯ 拒绝', 5_000);
        tui.write('\r');
      } else if (action === 'escape') {
        tui.write('\x1b');
      } else {
        tui.write('\x03');
      }

      await waitForCondition(
        () => {
          const viewport = tui.viewport();
          return (
            screenContains(viewport, '❯') &&
            (action === 'ctrl-c' || screenContains(viewport, 'The child respected the denial')) &&
            !screenContains(viewport, '工具授权') &&
            !screenContains(viewport, 'Working')
          );
        },
        `child approval ${action} to return to the prompt`,
        15_000,
      );
      await waitForTuiReady(tui);
      await tui.settleScreen();

      const output = stripAnsi(tui.viewport());
      expect(output).not.toContain('工具授权');
      expect(output).not.toContain('Working');
      expect(output).toContain('❯');
      expect(existsSync(externalFile)).toBe(false);
      // Deny/Esc permits exactly one child Model to consume the original denial
      // and one parent Model to report that child's result, without retrying.
      // Ctrl+C cancels the whole root, so no continuation is permitted.
      expect(server.getWorkRequestCount()).toBe(
        requestCountBeforeAction + (action === 'ctrl-c' ? 0 : 2),
      );

      const persisted = requirePersistedRuntimeReady(observePersistedTurnEvents(workspace, prompt));
      expect(persisted).toBeDefined();
      const database = new Database(workspace.databasePath, { readonly: true });
      try {
        const run = database
          .query<{ status: string }, [string]>('SELECT status FROM run WHERE id=?')
          .get(persisted!.turnId);
        expect(run).toBeDefined();
        expect(run!.status).toBe(action === 'ctrl-c' ? 'cancelled' : 'completed');
        const child = database
          .query<
            { state: string; result_json: string; child_session_id: string },
            [string, string]
          >(
            `SELECT c.state,c.result_json,c.child_session_id FROM execution c JOIN execution p ON p.id=c.parent_execution_id
           WHERE p.call_id=? AND p.run_id=? AND c.child_session_id IS NOT NULL`,
          )
          .get('call_cancelled_child', persisted!.turnId);
        const childOutcome = action === 'ctrl-c' ? 'cancelled' : 'succeeded';
        expect(child?.state).toBe(childOutcome);
        const childResult = JSON.parse(child!.result_json);
        expect(childResult).toMatchObject({ outcome: childOutcome });
        const writes = database
          .query<
            { id: string; dispatched: number; state: string; result_json: string },
            [string, string]
          >(
            'SELECT id,dispatched,state,result_json FROM execution WHERE call_id=? AND session_id=?',
          )
          .all('call_cancelled_child_write', child!.child_session_id);
        expect(writes).toHaveLength(1);
        expect(writes[0]!.dispatched).toBe(0);
        expect(writes[0]!.state).toBe(action === 'ctrl-c' ? 'cancelled' : 'failed');
        const modelCount = (runId: string, sessionId: string) =>
          database
            .query<{ count: number }, [string, string]>(
              "SELECT count(*) AS count FROM execution WHERE kind='model' AND run_id=? AND session_id=?",
            )
            .get(runId, sessionId)!.count;
        expect(modelCount(persisted!.turnId, persisted!.threadId)).toBe(
          action === 'ctrl-c' ? 2 : 3,
        );
        expect(modelCount(childResult.details.runId, child!.child_session_id)).toBe(
          action === 'ctrl-c' ? 1 : 2,
        );
        expect(
          database
            .query<{ count: number }, [string]>(
              "SELECT count(*) AS count FROM execution WHERE kind='tool' AND session_id=?",
            )
            .get(child!.child_session_id)!.count,
        ).toBe(1);
        if (action === 'ctrl-c') {
          expect(
            database
              .query<{ count: number }, [string, number]>(`
            SELECT count(*) AS count FROM change_event e JOIN execution x ON x.id=e.object_id
            WHERE x.root_work_command_id=(SELECT root_work_command_id FROM run WHERE id=?)
              AND e.cursor>? AND e.type='execution.dispatching' AND x.kind IN ('model','tool')
          `)
              .get(persisted!.turnId, beforeActionCursor)!.count,
          ).toBe(0);
        } else {
          expect(JSON.parse(writes[0]!.result_json)).toMatchObject({
            outcome: 'failed',
            content: 'approval_denied',
          });
          const approval = database
            .query<
              {
                state: string;
                answer_json: string;
                accepted_decision_revision: number | null;
              },
              [string, string]
            >(`
            SELECT state,answer_json,accepted_decision_revision FROM interaction
            WHERE execution_id=? AND session_id=? AND kind='approval'
          `)
            .get(writes[0]!.id, child!.child_session_id);
          expect(approval?.state).toBe('answered');
          expect(JSON.parse(approval!.answer_json)).toMatchObject({
            kind: 'approval',
            decision: 'deny',
          });
          expect(approval!.accepted_decision_revision).toBeNull();
          expect(output).toContain('The child respected the denial');
        }
      } finally {
        database.close();
      }
    },
    TIMEOUT,
  );
});

describe('TUI PTY System — Sub-agent Read File Flow', () => {
  let tui: PtyProcess;
  let server: ReturnType<typeof createMockModelServer>;
  let workspace: ReturnType<typeof createTestWorkspace>;

  beforeAll(async () => {
    server = createMockModelServer();
    workspace = createTestWorkspace();

    // Write a file inside the workspace so the sub-agent can read it
    writeFileSync(join(workspace.workspace, 'data.txt'), 'hello from workspace\nline 2');

    // Response #1: Main agent dispatches an explore sub-agent for the read-only task
    // Response #2: Sub-agent reads data.txt with absolute path (should succeed, no approval)
    // Response #3: Sub-agent reports result
    // Response #4: Main agent final response
    server.setResponses(
      publicAgentResponses(workspace, [
        {
          message: {
            content: 'I will dispatch a sub-agent to read a file.',
            tool_calls: [
              {
                id: 'call_spawn_reader',
                name: 'spawn_agent',
                args: {
                  task_name: 'Read workspace data file',
                  agent_type: 'explore',
                  message: `Read the file at ${join(workspace.workspace, 'data.txt')} using its absolute path. Report the content.`,
                },
              },
            ],
          },
        },
        {
          message: {
            content: 'I will read the file.',
            tool_calls: [
              {
                id: 'call_subagent_read',
                name: 'read_file',
                args: { path: join(workspace.workspace, 'data.txt') },
              },
            ],
          },
        },
        {
          expectedRequest: {
            toolResults: [
              { toolCallId: 'call_subagent_read', contentIncludes: ['hello from workspace'] },
            ],
          },
          message: { content: 'File content: hello from workspace.' },
        },
        {
          expectedRequest: {
            toolResults: [
              { toolCallId: 'call_spawn_reader', contentIncludes: ['hello from workspace'] },
            ],
          },
          message: { content: 'Sub-agent read completed successfully.' },
        },
      ]),
    );

    tui = await spawnReadyTui({ cols: 120, rows: 40, mockServer: server, workspace });
  });

  afterAll(async () => {
    await cleanupTuiSystemFixtures({ tuis: [tui], mockServers: [server], workspaces: [workspace] });
  });

  test(
    'sub-agent read_file with absolute path inside workspace succeeds without approval',
    async () => {
      const reading = tui.markScreen();
      await submitUserMessage(tui, server, 'Use an explore subagent to inspect data.txt', {
        timeout: 15000,
      });

      // Wait for sub-agent to complete — read should NOT trigger approval
      try {
        await waitForText(
          () => tui.outputSinceLastAction(),
          'Sub-agent read completed successfully.',
          TIMEOUT - 5000,
        );
      } catch (error) {
        console.log('  output after read timeout:', stripAnsi(tui.viewport()).slice(-4000));
        console.log(
          '  model requests after read timeout:',
          server.getWorkRequests().map((request) => request.messages.at(-1)),
        );
        throw error;
      }

      await waitForCondition(
        () =>
          !screenContains(tui.viewport(), 'Working') &&
          screenContains(tui.viewport(), 'Sub-agent read completed successfully.'),
        'the parent to settle after the child read',
      );
      await waitForOutputQuiescence(() => tui.outputSinceLastAction());
      await tui.settleScreen();
      expect(
        tui.screenFramesSince(reading).some((frame) => /等待你的批准|工具授权/.test(frame)),
      ).toBe(false);
      const output = tui.viewport();
      const clean = stripAnsi(output);
      console.log('  output after read:', clean.slice(-2000));

      // Sub-agent should have completed without cancellation
      expect(screenContains(output, 'Sub-agent read completed successfully.')).toBe(true);
      // No approval dialog should have appeared
      expect(screenContains(output, '工具授权')).toBe(false);
      // TUI prompt should be visible
      expect(screenContains(output, '❯')).toBe(true);
    },
    TIMEOUT,
  );
});

describe('TUI PTY System — Sub-agent Multi-round Natural Summary', () => {
  let tui: PtyProcess;
  let server: ReturnType<typeof createMockModelServer>;
  let workspace: ReturnType<typeof createTestWorkspace>;
  let summaryRetainedReadCapability = false;

  beforeAll(async () => {
    server = createMockModelServer();
    workspace = createTestWorkspace();
    const evidenceFiles = Array.from({ length: EXPLORATION_FIXTURE_READS }, (_, index) => {
      const filename = `bounded-evidence-${index + 1}.txt`;
      writeFileSync(join(workspace.workspace, filename), `evidence ${index + 1}\n`);
      return filename;
    });
    server.setResponses(
      publicAgentResponses(workspace, [
        {
          message: {
            content: 'I will delegate a bounded exploration.',
            tool_calls: [
              {
                id: 'call_bounded_explore',
                name: 'spawn_agent',
                args: {
                  task_name: 'Bounded exploration',
                  agent_type: 'explore',
                  message: 'Read the available evidence and report a concise result.',
                },
              },
            ],
          },
        },
        ...evidenceFiles.map((filename, index) => ({
          ...(index === 0
            ? {}
            : {
                expectedRequest: {
                  toolResults: [{ toolCallId: `call_bounded_read_${index}` }],
                },
              }),
          message: {
            tool_calls: [
              {
                id: `call_bounded_read_${index + 1}`,
                name: 'read_file',
                args: { path: filename },
              },
            ],
          },
        })),
        {
          response: (request) => {
            const tools = request.body.tools;
            summaryRetainedReadCapability =
              Array.isArray(tools) &&
              tools.some(
                (tool) =>
                  tool &&
                  typeof tool === 'object' &&
                  tool.function &&
                  typeof tool.function === 'object' &&
                  tool.function.name === 'read_file',
              );
            return {
              expectedRequest: {
                toolResults: [{ toolCallId: `call_bounded_read_${EXPLORATION_FIXTURE_READS}` }],
              },
              message: { content: 'BOUNDED_CHILD_FINAL\n第二项发现\n- multiline child result' },
            };
          },
        },
        {
          expectedRequest: {
            toolResults: [
              {
                toolCallId: 'call_bounded_explore',
                contentIncludes: ['BOUNDED_CHILD_FINAL', '第二项发现', 'multiline child result'],
              },
            ],
          },
          message: { content: 'BOUNDED_PARENT_FINAL' },
        },
      ]),
    );
    tui = await spawnReadyTui({ cols: 120, rows: 40, mockServer: server, workspace });
  });

  afterAll(async () => {
    await cleanupTuiSystemFixtures({ tuis: [tui], mockServers: [server], workspaces: [workspace] });
  });

  test(
    'retains read capability through the original complete workload and lets the child naturally summarize before the parent completes',
    async () => {
      await submitUserMessage(tui, server, 'Run a bounded explore child', { timeout: 15_000 });
      await waitForText(() => tui.outputSinceLastAction(), 'BOUNDED_PARENT_FINAL', TIMEOUT);
      await waitForOutputQuiescence(() => tui.outputSinceLastAction());

      const output = stripAnsi(tui.scrollback());
      expect(summaryRetainedReadCapability).toBe(true);
      // One spawn, twelve reads, the child summary, list_agents and the parent summary.
      expect(server.getWorkRequestCount()).toBe(EXPLORATION_FIXTURE_READS + 4);
      const replies = server
        .getWorkRequests()
        .map((request) => request.messages.at(-1)?.tool_call_id);
      for (let i = 1; i <= EXPLORATION_FIXTURE_READS; i++)
        expect(replies.filter((id) => id === 'call_bounded_read_' + i)).toHaveLength(1);
      const directory = server
        .getWorkRequests()
        .at(-1)
        ?.messages.filter(
          (message) =>
            message.role === 'tool' && message.tool_call_id === 'directory-call_bounded_explore',
        );
      expect(directory).toHaveLength(1);
      expect(output).toContain('BOUNDED_PARENT_FINAL');
      expect(output).not.toContain('Working');
      expect(output).not.toContain('Cancellation was not accepted');
    },
    TIMEOUT,
  );
});

describe('TUI PTY System — Concurrent Sub-agent Aggregation', () => {
  let tui: PtyProcess;
  let server: ReturnType<typeof createMockModelServer>;
  let workspace: ReturnType<typeof createTestWorkspace>;

  beforeAll(async () => {
    server = createMockModelServer();
    workspace = createTestWorkspace();
    server.setResponses(
      publicAgentResponses(workspace, [
        {
          message: {
            content: 'I will inspect two independent areas concurrently.',
            tool_calls: [
              {
                id: 'call_parallel_runtime',
                name: 'spawn_agent',
                args: {
                  task_name: 'Inspect runtime packages',
                  agent_type: 'explore',
                  message: 'Inspect the runtime package layout and report a short summary.',
                },
              },
              {
                id: 'call_parallel_tests',
                name: 'spawn_agent',
                args: {
                  task_name: 'Inspect test layout',
                  agent_type: 'explore',
                  message: 'Inspect the test layout and report a short summary.',
                },
              },
            ],
          },
        },
        { delay: 1_000, message: { content: 'Runtime package inspection complete.' } },
        { delay: 1_000, message: { content: 'Test layout inspection complete.' } },
        {
          expectedRequest: {
            toolResults: [
              {
                toolCallId: 'call_parallel_runtime',
                contentIncludes: ['inspection complete'],
              },
              {
                toolCallId: 'call_parallel_tests',
                contentIncludes: ['inspection complete'],
              },
            ],
          },
          message: { content: 'Concurrent delegation completed.' },
        },
      ]),
    );
    tui = await spawnReadyTui({ cols: 120, rows: 40, mockServer: server, workspace });
  });

  afterAll(async () => {
    await cleanupTuiSystemFixtures({ tuis: [tui], mockServers: [server], workspaces: [workspace] });
  });

  test(
    'keeps concurrently dispatched children in one stable card without duplicate React keys',
    async () => {
      await submitUserMessage(tui, server, 'Inspect runtime and tests with parallel subagents', {
        timeout: 15_000,
      });
      const aggregation = tui.markScreen();
      await waitForText(() => tui.viewport(), 'Delegating · 2 agents', TIMEOUT);
      await tui.settleScreen();

      const active = stripAnsi(tui.viewport());
      expect(active).toContain('Explore · Inspect runtime packages');
      expect(active).toContain('Explore · Inspect test layout');
      expect(active).not.toContain('Encountered two children with the same key');

      await waitForText(
        () => tui.outputSinceLastAction(),
        'Concurrent delegation completed.',
        TIMEOUT,
      );
      await waitForCondition(
        () =>
          screenContains(tui.viewport(), 'Concurrent delegation completed.') &&
          screenContains(tui.viewport(), 'Delegated · 2 agents · 2 succeeded') &&
          !screenContains(tui.viewport(), 'Working'),
        'the combined card to settle before reading the final viewport',
      );
      await tui.settleScreen();
      const completed = stripAnsi(tui.viewport());
      expect(
        tui
          .screenFramesSince(aggregation)
          .some((frame) => (frame.match(/Delegated · 2 agents/g) ?? []).length > 1),
      ).toBe(false);
      expect(completed).toContain('Delegated · 2 agents · 2 succeeded');
      expect(completed.match(/Delegated · 2 agents/g)).toHaveLength(1);
      expect(completed).not.toContain('Encountered two children with the same key');
    },
    TIMEOUT,
  );
});

describe('TUI PTY System — Concurrent Sub-agent Cancellation Queue', () => {
  let tui: PtyProcess;
  let server: ReturnType<typeof createMockModelServer>;
  let workspace: ReturnType<typeof createTestWorkspace>;

  beforeEach(async () => {
    server = createMockModelServer();
    workspace = createTestWorkspace();
    const childStarts = new Set<number>();
    let searchContinued = false;
    // Concurrent child requests and the search continuation have no global order.
    // Bind the original response to its actual user task/result, not its queue slot.
    const childResponse = (request: MockChatRequest): MockResponse => {
      const result = request.messages.filter(
        (message) => message.role === 'tool' && message.tool_call_id === 'call_cancel_empty_search',
      );
      if (result.length) {
        if (result.length !== 1 || !childStarts.has(1) || searchContinued)
          throw Error('original cancellation search continuation identity mismatch');
        searchContinued = true;
        return {
          expectedRequest: {
            toolResults: [
              {
                toolCallId: 'call_cancel_empty_search',
                contentIncludes: ['"exit_code":1', '"output":""', '"terminal":true'],
              },
            ],
          },
          delay: 5_000,
          message: { content: 'Cancellation area 1 inspection complete.' },
        };
      }
      const user = request.messages
        .filter((message) => message.role === 'user')
        .map((message) =>
          typeof message.content === 'string' ? message.content : JSON.stringify(message.content),
        )
        .join('\n');
      const matches = [1, 2, 3, 4].filter((area) =>
        user.includes(`Inspect cancellation area ${area} and report a short summary.`),
      );
      if (matches.length !== 1 || childStarts.has(matches[0]!))
        throw Error('original cancellation child task identity mismatch');
      const area = matches[0]!;
      childStarts.add(area);
      return area === 1
        ? {
            message: {
              tool_calls: [
                {
                  id: 'call_cancel_empty_search',
                  name: 'shell_execute',
                  args: { command: 'rg KITE_EMPTY_SUBAGENT_CANCEL_SENTINEL_7D7C .' },
                },
              ],
            },
          }
        : { delay: 5_000, message: { content: `Cancellation area ${area} inspection complete.` } };
    };
    server.setResponses(
      publicAgentResponses(workspace, [
        {
          toolContinuation: 'aborted',
          message: {
            content: 'I will inspect four areas concurrently.',
            tool_calls: Array.from({ length: 4 }, (_, index) => ({
              id: `call_cancel_child_${index + 1}`,
              name: 'spawn_agent',
              args: {
                task_name: `Inspect cancellation area ${index + 1}`,
                agent_type: 'explore',
                message: `Inspect cancellation area ${index + 1} and report a short summary.`,
              },
            })),
          },
        },
        ...Array.from({ length: 5 }, () => ({ response: childResponse })),
        { message: { content: 'Queued successor completed after child cleanup.' } },
      ]),
    );
    tui = await spawnReadyTui({
      cols: 120,
      rows: 40,
      mockServer: server,
      workspace,
      entryPath: resolve(import.meta.dir, '..', 'fixtures', 'four-subagents-tui.tsx'),
    });
  });

  afterEach(async () => {
    await cleanupTuiSystemFixtures({ tuis: [tui], mockServers: [server], workspaces: [workspace] });
  });

  test(
    'keeps child identities visible and dispatches a queued successor only after cancellation cleanup',
    async () => {
      await submitUserMessage(tui, server, 'Start four cancellable subagents', {
        timeout: 15_000,
      });
      await waitForText(() => tui.outputSinceLastAction(), 'Delegating · 4 agents', TIMEOUT);
      await waitForCondition(
        () => server.getWorkRequestCount() === 7,
        'an empty child search result to reach the next model request',
        TIMEOUT,
      );
      await waitForText(
        () => tui.viewport(),
        'Bash rg KITE_EMPTY_SUBAGENT_CANCEL_SENTINEL_7D7C .',
        TIMEOUT,
      );
      await tui.settleScreen();
      expect(stripAnsi(tui.scrollback())).not.toContain('Invalid AcceptedPresentationEnvelope');
      const active = stripAnsi(tui.viewport());
      for (let index = 1; index <= 4; index += 1) {
        expect(active).toContain(`Explore · Inspect cancellation area ${index}`);
      }
      const activeGroupStart = active.indexOf('Delegating · 4 agents');
      const activeGroupEnd = active.indexOf('\n\n', activeGroupStart);
      const activeGroup = active
        .slice(activeGroupStart, activeGroupEnd < 0 ? undefined : activeGroupEnd)
        .replace(/\d+s/g, '<elapsed>');

      const queued = await submitUserMessageForDeferredDelivery(
        tui,
        server,
        'Run after cancellation cleanup',
        {
          acceptWhen: (viewport) => screenContains(viewport, '↵ Run after cancellation cleanup'),
          timeout: 15_000,
        },
      );
      expect(
        server.hasRequestMessage('Run after cancellation cleanup', queued.requestBaseline),
      ).toBe(false);
      const queuedViewport = stripAnsi(tui.viewport());
      const queuedGroupStart = queuedViewport.indexOf('Delegating · 4 agents');
      const queuedGroupEnd = queuedViewport.indexOf('\n\n', queuedGroupStart);
      const queuedGroup = queuedViewport
        .slice(queuedGroupStart, queuedGroupEnd < 0 ? undefined : queuedGroupEnd)
        .replace(/\d+s/g, '<elapsed>');
      expect(queuedGroup).toBe(activeGroup);

      const cancelStartedAt = Date.now();
      const cancellationFrames = tui.markScreen();
      tui.write('\x1b');
      await waitForCondition(
        () =>
          tui
            .screenFramesSince(cancellationFrames)
            .some((frame) => screenContains(frame, 'Cancelling')),
        'visible cancellation acknowledgement before authoritative terminal',
        1_000,
      );
      expect(Date.now() - cancelStartedAt).toBeLessThan(1_000);
      // Repeated keys must coalesce onto the same in-flight Runtime command.
      tui.write('\x1b');
      tui.write('\x1b');

      await waitForCondition(
        () =>
          server
            .getWorkRequests()
            .slice(queued.requestBaseline)
            .some((request) =>
              request.messages.some(
                (message) =>
                  message.role === 'user' && message.content === 'Run after cancellation cleanup',
              ),
            ),
        'queued successor model request after subagent cleanup',
        TIMEOUT,
      );
      await waitForText(
        () => tui.outputSinceLastAction(),
        'Queued successor completed after child cleanup.',
        TIMEOUT,
      );

      await tui.settleScreen();
      const output = stripAnsi(tui.scrollback());
      expect(output).not.toContain('Task could not continue: Internal error');
      expect(output).not.toContain('Cancellation was not accepted');
      expect(output).not.toContain('Invalid AcceptedPresentationEnvelope');
      const successorPromptCount = output.split('Run after cancellation cleanup').length - 1;
      if (successorPromptCount !== 1) {
        throw new Error(
          `expected one visible successor prompt, found ${successorPromptCount}:\n${output}`,
        );
      }
      const persisted = requirePersistedRuntimeReady(
        observePersistedTurnEvents(workspace, 'Start four cancellable subagents'),
      );
      if (!persisted) throw new Error('Expected the cancelled predecessor turn.');
      const database = new Database(workspace.databasePath, { readonly: true });
      try {
        // The new Runtime's scoped terminal receipts replace retired synthetic cleanup
        // events: all four original parent calls must own a stopped child carrier.
        const carriers = database
          .query<
            {
              id: string;
              call_id: string;
              child_session_id: string;
              state: string;
              completed_cursor: number;
              result_json: string;
            },
            [string, string]
          >(`
        SELECT c.id,p.call_id,c.child_session_id,c.state,c.completed_cursor,c.result_json
        FROM execution c JOIN execution p ON c.parent_execution_id=p.id
        WHERE p.run_id=? AND p.session_id=? AND c.kind='job'
          AND p.call_id IN ('call_cancel_child_1','call_cancel_child_2',
                           'call_cancel_child_3','call_cancel_child_4')
          AND c.root_work_command_id=p.root_work_command_id
          AND c.root_work_seq=p.root_work_seq
          AND c.origin_store_id=p.origin_store_id
          AND c.root_session_id=p.root_session_id
      `)
          .all(persisted.turnId, persisted.threadId);
        expect(carriers).toHaveLength(4);
        const searches = database
          .query<{ session_id: string; adapter_id: string; result_json: string }, [string]>(`
          SELECT session_id,adapter_id,result_json FROM execution
          WHERE call_id='call_cancel_empty_search' AND run_id IN
            (SELECT id FROM run WHERE root_work_command_id=(SELECT root_work_command_id FROM run WHERE id=?))
        `)
          .all(persisted.turnId);
        expect(searches).toHaveLength(1);
        expect(searches[0]!.adapter_id).toBe('shell.execute');
        expect(searches[0]!.session_id).toBe(
          carriers.find((carrier) => carrier.call_id === 'call_cancel_child_1')!.child_session_id,
        );
        // rg's no-match result has no stdout/stderr but still reaches exactly
        // one child continuation before cancellation, rather than being dropped.
        const receipt = JSON.parse(searches[0]!.result_json);
        const noMatch = { exit_code: 1, output: '', terminal: true, has_more: false };
        expect(JSON.parse(receipt.content)).toMatchObject(noMatch);
        expect(receipt.details).toMatchObject({
          ...noMatch,
          outputPosition: { afterSeq: '0', offset: 0 },
          outputStart: { afterSeq: '0', offset: 0 },
          execution: { authorization: { dispatched: true }, result: { details: { exitCode: 1 } } },
        });
        expect(new Set(carriers.map((carrier) => carrier.call_id)).size).toBe(4);
        for (const carrier of carriers) {
          expect(carrier.state).toBe('cancelled');
          expect(carrier.completed_cursor).toBeGreaterThan(0);
          const result = JSON.parse(carrier.result_json);
          expect(result).toMatchObject({
            outcome: 'cancelled',
            details: { childSessionId: carrier.child_session_id, status: 'cancelled' },
          });
          const child = database
            .query<{ status: string; is_active: number }, [string, string]>(
              'SELECT status,is_active FROM run WHERE id=? AND session_id=?',
            )
            .get(result.details.runId, carrier.child_session_id);
          expect(child).toEqual({ status: 'cancelled', is_active: 0 });
        }
        const successor = database
          .query<{ cursor: number }, [string, string]>(`
        SELECT e.cursor FROM message m JOIN message_part p ON p.message_id=m.id
        JOIN run r ON r.id=m.run_id AND r.session_id=m.session_id
        JOIN execution x ON x.run_id=r.id AND x.session_id=r.session_id AND x.kind='model'
        JOIN change_event e ON e.object_id=x.id AND e.scope_session_id=x.session_id
        WHERE m.role='user' AND m.session_id=? AND p.ordinal=0
          AND json_extract(p.json,'$.content')=? AND e.type='execution.dispatching'
        ORDER BY e.cursor LIMIT 1
      `)
          .get(persisted.threadId, 'Run after cancellation cleanup');
        // A queued input and its waiting Run may be recorded before cleanup;
        // actual successor Model dispatch must follow all four terminal carriers.
        expect(successor?.cursor).toBeGreaterThan(
          Math.max(...carriers.map((carrier) => carrier.completed_cursor)),
        );
        const readSuccessors = () =>
          database
            .query<{ id: string; status: string }, [string, string]>(`
          SELECT DISTINCT r.id,r.status FROM run r JOIN message m ON m.run_id=r.id AND m.session_id=r.session_id
          JOIN message_part p ON p.message_id=m.id AND p.ordinal=0
          WHERE m.session_id=? AND m.role='user' AND json_extract(p.json,'$.content')=?
        `)
            .all(persisted.threadId, 'Run after cancellation cleanup');
        // The first streamed answer can be visible before the terminal transaction.
        await waitForCondition(
          () =>
            readSuccessors()[0]?.status === 'completed' &&
            !screenContains(tui.viewport(), 'Working'),
          'successor persisted and returned to idle',
        );
        const successorRuns = readSuccessors();
        expect(successorRuns).toHaveLength(1);
        expect(successorRuns[0]!.status).toBe('completed');
        const dispatches = database
          .query<{ cursor: number; kind: string }, [string]>(`
          SELECT e.cursor,x.kind FROM change_event e JOIN execution x ON x.id=e.object_id
          JOIN run r ON r.id=? AND r.origin_store_id=x.origin_store_id
            AND r.root_work_command_id=x.root_work_command_id AND r.root_work_seq=x.root_work_seq
          WHERE e.type='execution.dispatching' ORDER BY e.cursor
        `)
          .all(successorRuns[0]!.id);
        expect(dispatches.length).toBeGreaterThan(0);
        expect(
          dispatches.every(
            (event) =>
              event.cursor > Math.max(...carriers.map((carrier) => carrier.completed_cursor)),
          ),
        ).toBe(true);
        expect(dispatches.filter((event) => event.kind === 'model')).toHaveLength(1);
        const unknown = database
          .query<{ total: number }, [string]>(
            "SELECT count(*) AS total FROM execution WHERE root_work_command_id=(SELECT root_work_command_id FROM run WHERE id=?) AND state='outcome_unknown'",
          )
          .get(persisted.turnId);
        expect(unknown?.total).toBe(0);
      } finally {
        database.close();
      }
    },
    TIMEOUT,
  );
});

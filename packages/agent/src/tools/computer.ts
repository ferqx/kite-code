import { setTimeout as delay } from 'node:timers/promises';
import type {
  ArtifactRef,
  Json,
  PublicExecution,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../extensions';
import { parseDesktopCommand } from '../jobs/desktop-application';
import type { BrowserCodeExecutor } from './browser/execute';
import { reviewComputerAction } from './computer-review';
import {
  ComputerVision,
  type DesktopVisual,
  needsImage,
  observationArgs,
  visualGestures,
} from './computer-vision';
import { completeForegroundShell } from './shell-foreground';

const actions = new Map([
  ['status', 'status'],
  ['launch', 'launch'],
  ['snapshot', 'snapshot'],
  ['click', 'click'],
  ['setValue', 'set-value'],
  ['open', 'open'],
  ['save', 'save'],
]);

// Treat even the sandbox's wire frames as untrusted. Round-trip every argument
// through the same closed grammar used by the native application adapter.
export function computerCommand(app: string, method: string, args: Json, workspaceRoot?: string) {
  const action = actions.get(method);
  if (!action || !args || typeof args !== 'object' || Array.isArray(args))
    throw Error('invalid_computer_action');
  let command = `computer_execute ${action} --app '${app}'`;
  const fields = ['windowId', 'name', 'text', 'file', 'state'];
  if (Object.keys(args).some((k) => !fields.includes(k))) throw Error('invalid_computer_arguments');
  for (const key of fields) {
    let value = args[key];
    if (value === undefined || key === 'text') continue;
    if (typeof value !== 'string' || value.includes("'")) throw Error('invalid_computer_arguments');
    if (key === 'file' && value.startsWith('/')) {
      // Strip only the exact bound root. Keep every subsequent component for
      // the native grammar and the worker's no-symlink identity checks.
      const prefix = workspaceRoot === '/' ? '/' : workspaceRoot + '/';
      if (!workspaceRoot || !value.startsWith(prefix))
        throw Error('computer_file_outside_workspace');
      value = value.slice(prefix.length);
    }
    command +=
      key === 'windowId'
        ? ` --window-id ${value}`
        : key === 'state'
          ? ` --state ${value}`
          : ` --${key} '${value}'`;
  }
  if (args.text !== undefined) {
    if (typeof args.text !== 'string') throw Error('invalid_computer_arguments');
    command += ` --text-json ${JSON.stringify(args.text)}`;
  }
  const parsed = parseDesktopCommand(command);
  if (
    !parsed ||
    parsed.app !== app ||
    parsed.action !== action ||
    parsed.windowId !== args.windowId ||
    parsed.text !== args.text ||
    parsed.state !== args.state ||
    (['click', 'setValue', 'save'].includes(method) && !parsed.state)
  )
    throw Error('invalid_computer_arguments');
  return command;
}

async function runAction(
  context: ToolContext,
  key: string,
  app: string,
  command: string,
  timeoutMs = 30000,
) {
  const ref = await context.operations.ensure({
    key,
    cancellation: 'attached',
    request: {
      kind: 'job',
      definitionId: 'shell.command',
      definitionVersion: '1',
      input: { command, gui: app, permissions: { filesystem: 'full_access', network: 'internet' } },
    },
  });
  const result = await completeForegroundShell(ref, context, timeoutMs, 'standalone');
  const details = result.details as
    | {
        execution?: PublicExecution;
        truncated?: boolean;
        output?: { items: { stream: string; content: string }[] };
      }
    | undefined;
  const stdout = details?.output?.items
    .filter((item) => item.stream === 'stdout')
    .map((item) => item.content)
    .join('');
  let receipt: Json = null;
  if (stdout && !details?.truncated) {
    try {
      receipt = JSON.parse(stdout);
    } catch {
      /* no verifiable receipt */
    }
  }
  const dispatched = details?.execution?.authorization?.dispatched;
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return {
      outcome: dispatched === false ? result.outcome : ('outcome_unknown' as const),
      receipt: null,
    };
  }
  return { outcome: result.outcome, receipt };
}

export function createComputerTool(
  createExecutor: (scope: string) => Promise<BrowserCodeExecutor>,
  controls: {
    desktopVisual?: DesktopVisual;
    reviewComputer?: boolean;
    desktopEnabled?: () => boolean;
    desktopAccess?: () => Promise<boolean>;
  },
  workspaceRoot?: string,
): ToolDefinition {
  const { desktopEnabled: enabled = () => true, desktopAccess: access } = controls;
  const vision = controls.desktopVisual ? new ComputerVision(controls.desktopVisual) : undefined;
  return {
    id: 'computer.execute',
    version: '1',
    model: { name: 'computer_execute' },
    description:
      'Run isolated JavaScript against one authorized macOS application (bundle name without .app). Await computer.status(), launch(), snapshot({windowId?}), click({windowId,name,state}), setValue({windowId,name,text,file?,state}), open({file,text?}) or save({windowId,file,state}) on computer. Use a workspace-relative .txt file path. Use the latest snapshot.window and snapshot.state. Return the final expression or console.log. Each call starts fresh. Never replay uncertain effects. Use computer.wait({windowId,text,timeoutMs?}) for visible accessibility text (1-15000 ms, default 5000).' +
      (vision
        ? ' Prefer named AX controls. For an unknown visual target use computer.snapshot({windowId?,target:"label or visual description",gesture?:"drag"|"doubleClick"|"rightClick"|"scroll"|"press"}). If AX cannot address it the tool attaches the window image. In the next call use computer.click({imageRef,x,y}) or computer.drag({imageRef,x,y,toX,toY}) in integer image pixels from top left. Also doubleClick/rightClick({imageRef,x,y}), scroll({imageRef,x,y,direction,amount?}) in pixels (up/down/left/right, 1-2000) or press({imageRef,key}) on the already foreground window (arrows, Home, End, PageUp, PageDown, Meta+F/A/Plus/Minus/0). Use each image once. Verify via a new snapshot. Never target window controls or credentials.'
        : ''),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['app', 'code'],
      properties: {
        description: {
          type: 'string',
          maxLength: 120,
          description:
            "Briefly describe this step in the user's language, e.g. 点击「加」. Omit secrets and private input.",
        },
        app: { type: 'string', minLength: 1, maxLength: 100 },
        code: { type: 'string', minLength: 1, maxLength: 16384 },
      },
    },
    async execute(input, context) {
      const { app, code } = input as { app: string; code: string };
      let executor: BrowserCodeExecutor | undefined;
      let stopped: ToolResult | undefined;
      let pending: Promise<Json> | undefined;
      let count = 0;
      let completed = 0;
      // Only this host-side callback sees the actual Job receipt. Never infer
      // actions from the sandbox's return value or console output.
      let computerAction: Json = { kind: 'none', target: '' };
      let result: ToolResult;
      const fail = (content: string): ToolResult => ({
        outcome: 'failed',
        content: completed
          ? `${content}. ${completed} earlier actions completed. Inspect before continuing. Do not replay.`
          : content,
      });
      const unknown = (): ToolResult => ({
        outcome: 'outcome_unknown',
        content:
          'Computer action or cleanup unconfirmed. Inspect before continuing. Do not replay.',
      });
      let observation: ArtifactRef | undefined;
      let visualInfo: Json | undefined;
      let gestureInfo: Json | undefined;
      async function visual(
        view: Record<string, Json>,
        gesture?: ReturnType<ComputerVision['gesture']>,
      ) {
        let authorized = false;
        try {
          if (!vision || !enabled()) throw Error('computer_visual_unavailable');
          if (
            controls.reviewComputer &&
            gesture &&
            gesture.action !== 'scroll' &&
            gesture.action !== 'press'
          ) {
            await reviewComputerAction(context, {
              app,
              method: gesture.action,
              visual: true,
              window: String(view.window),
              identity: {
                coords: gesture.coords,
                key: gesture.key ?? null,
                state: view.state ?? null,
              },
            });
          }
          const result = await vision.perform(
            context,
            app,
            view,
            async (command) => {
              const { receipt, outcome } = await runAction(
                context,
                `computer-${context.executionId}-${++count}`,
                app,
                command,
              );
              if (!enabled() || outcome !== 'succeeded' || !receipt)
                throw Error('computer_visual_not_authorized_or_window_changed');
              authorized = true;
              return receipt;
            },
            gesture,
          );
          observation = result.artifact;
          visualInfo = result.info;
          if (gesture) gestureInfo = result.info;
          if (gesture || !gestureInfo)
            computerAction = gesture
              ? {
                  kind: gesture.action,
                  target:
                    gesture.key ??
                    (gesture.scroll
                      ? gesture.scroll.direction + ' ' + gesture.scroll.amount
                      : '(' +
                        gesture.coords.slice(0, 2).join(', ') +
                        ')' +
                        (gesture.coords.length === 4
                          ? ' → (' + gesture.coords.slice(2).join(', ') + ')'
                          : '')),
                }
              : { kind: 'snapshot', target: app };
          completed++;
          return result.info;
        } catch (error) {
          const msg =
            error instanceof Error && /^computer_[a-z_]+$/.test(error.message)
              ? error.message
              : 'computer_visual_failed';
          stopped =
            gesture && authorized && !/^computer_visual_(stale|blocked|unavailable)$/.test(msg)
              ? {
                  ...unknown(),
                  content: msg + '. Input unconfirmed. Inspect before continuing. Do not replay.',
                }
              : fail(msg);
          throw Error(msg);
        }
      }
      async function dispatch(method: string, args: Json) {
        context.signal.throwIfAborted();
        if (visualInfo && (method !== 'snapshot' || observation)) {
          stopped = fail('computer_visual_requires_next_call');
          throw Error('computer_visual_requires_next_call');
        }
        let command: string;
        let requestArgs: ReturnType<typeof observationArgs>;
        try {
          if (!enabled()) throw Error('computer_control_disabled');
          requestArgs = observationArgs(method, args);
          if (
            visualGestures.includes(method) ||
            (method === 'click' && 'imageRef' in requestArgs.args)
          ) {
            if (!vision) throw Error('computer_visual_unavailable');
            const gesture = vision.gesture(context, app, method, args);
            return visual({ window: gesture.basis.windowId, state: gesture.basis.state }, gesture);
          }
          if (method === 'wait') {
            const { windowId, text, timeoutMs = 5000 } = requestArgs.args;
            if (
              Object.keys(requestArgs.args).some(
                (k) => !['windowId', 'text', 'timeoutMs'].includes(k),
              ) ||
              typeof windowId !== 'string' ||
              !/^w-\d{1,12}$/.test(windowId) ||
              typeof text !== 'string' ||
              !text.trim() ||
              text.length > 256 ||
              typeof timeoutMs !== 'number' ||
              !Number.isInteger(timeoutMs) ||
              timeoutMs < 1 ||
              timeoutMs > 15000
            )
              throw Error('invalid_computer_wait');
            const until = performance.now() + timeoutMs;
            const snapshot = computerCommand(app, 'snapshot', { windowId });
            for (let attempt = 0; attempt < 32; attempt++) {
              context.signal.throwIfAborted();
              if (!enabled()) throw Error('computer_control_disabled');
              if (attempt && performance.now() >= until) break;
              const read = await runAction(
                context,
                `computer-${context.executionId}-${++count}`,
                app,
                snapshot,
                Math.max(1, Math.ceil(until - performance.now())),
              );
              context.signal.throwIfAborted();
              if (read.outcome !== 'succeeded' || !read.receipt) {
                if (read.outcome === 'outcome_unknown' || read.outcome === 'succeeded')
                  stopped = unknown();
                else if (read.outcome === 'cancelled' && performance.now() >= until)
                  throw Error('computer_wait_timeout');
                else if (read.outcome === 'cancelled')
                  stopped = { outcome: 'cancelled', content: 'Computer wait cancelled.' };
                throw Error('computer_wait_stopped');
              }
              const row = read.receipt;
              if (row.window !== windowId || row.incomplete)
                throw Error('computer_wait_window_unavailable');
              if (performance.now() >= until) break;
              const entries = [
                row.title,
                ...(Array.isArray(row.values) ? row.values : []),
                ...(Array.isArray(row.buttons) ? row.buttons : []),
              ];
              if (Array.isArray(row.fields))
                for (const f of row.fields)
                  if (f && typeof f === 'object' && !Array.isArray(f))
                    entries.push(f.name, f.value);
              const match = entries.find((e) => typeof e === 'string' && e.includes(text));
              if (typeof match === 'string') {
                if (!completed) computerAction = { kind: 'wait', target: app };
                completed++;
                return { window: windowId, matched: true, text };
              }
              if (performance.now() >= until) break;
              await delay(Math.min(500, until - performance.now()), undefined, {
                signal: context.signal,
              });
            }
            throw Error('computer_wait_timeout');
          }
          command = computerCommand(app, method, requestArgs.args, workspaceRoot);
          if (controls.reviewComputer && ['click', 'setValue', 'open', 'save'].includes(method)) {
            const action = parseDesktopCommand(command)!;
            await reviewComputerAction(context, {
              app,
              method,
              target: action.name ?? action.file,
              window: action.windowId,
              state: action.state,
              value: action.text,
              identity: command,
            });
            if (!enabled()) throw Error('computer_control_disabled');
          }
        } catch (error) {
          stopped ??= context.signal.aborted
            ? { outcome: 'cancelled', content: 'Computer action cancelled.' }
            : fail(error instanceof Error ? error.message : 'invalid_computer_action');
          throw error;
        }
        const { outcome, receipt } = await runAction(
          context,
          `computer-${context.executionId}-${++count}`,
          app,
          command,
        );
        if (outcome === 'succeeded' && receipt) {
          const request = parseDesktopCommand(command)!;
          if (
            (method === 'snapshot' || receipt.notClicked === true) &&
            needsImage(receipt, requestArgs.target, requestArgs.gesture)
          ) {
            if (vision)
              return visual({ ...receipt, state: receipt.visualState ?? receipt.state ?? null });
            if (receipt.notClicked === true) {
              stopped = fail('expected_one_matching_control');
              throw Error('computer_action_stopped');
            }
          }
          delete receipt.visualState;
          if (method === 'save' || (method === 'open' && request.text !== undefined)) {
            if (
              !request.file ||
              receipt.file !== request.file ||
              receipt.diskVerified !== true ||
              typeof receipt.bytes !== 'number' ||
              !Number.isSafeInteger(receipt.bytes) ||
              receipt.bytes <= 0 ||
              (request.text !== undefined &&
                (receipt.editorValue !== request.text ||
                  receipt.bytes !== Buffer.byteLength(request.text)))
            ) {
              stopped = unknown();
              throw Error('computer_save_unconfirmed');
            }
            computerAction = { kind: 'save', target: request.file };
          } else if (method === 'open') {
            computerAction = { kind: 'open', target: request.file! };
          } else if (method === 'click' || method === 'setValue') {
            computerAction = { kind: method, target: request.name! };
          } else if (!completed || method === 'launch') {
            computerAction = { kind: method, target: app };
          }
          completed++;
          return receipt;
        }
        const reason = receipt
          ? JSON.stringify(receipt)
          : 'Computer action stopped or denied. Do not retry automatically.';
        if (outcome === 'outcome_unknown' || outcome === 'succeeded' || receipt?.attempted === true)
          stopped = unknown();
        else if (outcome === 'cancelled') stopped = { outcome, content: reason };
        else stopped = fail(reason);
        throw Error('computer_action_stopped');
      }
      try {
        computerCommand(app, 'status', {});
        if (!enabled()) return fail('computer_control_disabled');
        if (access && !(await access().catch(() => false))) return fail('computer_access_required');
        context.signal.throwIfAborted();
        executor = await createExecutor(context.executionId);
        const value = await executor.execute({
          code,
          signal: context.signal,
          call(method, args) {
            if (stopped) throw Error('computer_action_stopped');
            pending = dispatch(method, args);
            return pending;
          },
        });
        result = value.failure
          ? fail(value.failure.message)
          : {
              outcome: 'succeeded',
              details: { computerAction },
              content: JSON.stringify({ output: value.output, value: value.value, actions: count }),
            };
      } catch (error) {
        if (error instanceof Error && error.message === 'browser_executor_cleanup_unknown')
          stopped = unknown();
        result = fail(
          error instanceof Error &&
            /^(invalid_computer_|computer_control_|browser_executor_)/.test(error.message)
            ? error.message.replace(/^browser_executor_/, 'computer_executor_')
            : 'computer_execution_failed',
        );
      } finally {
        // A broken worker pipe must not abandon an already accepted native Job.
        if (pending)
          await pending.catch(() => {
            if (!stopped && count) stopped = unknown();
          });
        if (executor && !(await executor.close().catch(() => ({ confirmed: false }))).confirmed)
          stopped = unknown();
      }
      if (!stopped && visualInfo && result.outcome === 'succeeded') {
        result.content = JSON.stringify({
          ...JSON.parse(result.content),
          visual: visualInfo,
          ...(gestureInfo ? { gesture: gestureInfo } : {}),
        });
        if (observation) {
          result.artifactRefs = [observation];
          result.modelImages = [observation];
        }
      }
      return stopped ?? result;
    },
  };
}

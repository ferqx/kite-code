import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { Json, ToolDefinition, ToolResult } from '../extensions';
import { launchIdentity, verifyLaunchIdentities } from '../jobs/launch-identity';
import type { BrowserCodeExecutor } from './browser/execute';

// Detect explicit legacy invocations, without blocking searches for the package name.
export function invokesWindowsDesktop(command: string) {
  return /(?:^|[;&|(\r\n])\s*(?:call\s+|start-process\s+)?(?:["'](?:[^"'\r\n]*[\\/])?|[^\s"';&|()]*[\\/])?agent-desktop(?:\.exe)?["']?(?=\s|$|[;&|)])/i.test(
    command,
  );
}

type Control = { name: string; ref: string; action: string };
type View = { window: string; state: string; controls: Control[]; text: string[] };

function check(condition: unknown, reason = 'invalid_computer_arguments'): asserts condition {
  if (!condition) throw Error(reason);
}
function record(value: Json | undefined): { [key: string]: Json } {
  check(value && typeof value === 'object' && !Array.isArray(value));
  return value;
}

// Never accept a reference from script output, window titles or visible text.
export function windowsView(data: Json, id: string): View {
  const snapshot = record(data);
  check(
    record(snapshot.window).id === id && snapshot.complete === true,
    'computer_snapshot_incomplete',
  );
  const controls: Control[] = [],
    text: string[] = [];
  function visit(raw: Json) {
    const node = record(raw);
    const states = Array.isArray(node.states) ? node.states : [];
    if (states.includes('protected') || node.role === 'securetextfield') return;
    const name = typeof node.name === 'string' ? node.name : '';
    if (name) text.push(name);
    if (typeof node.value === 'string' && node.value) text.push(node.value);
    const ref = node.ref_id;
    if (
      typeof ref === 'string' &&
      /^@[a-zA-Z0-9_-]+:e[0-9]+$/.test(ref) &&
      !states.includes('disabled') &&
      Array.isArray(node.available_actions)
    ) {
      if (
        node.available_actions.includes('Click') &&
        name &&
        ![
          name,
          node.native_role,
          node.subrole,
          node.native_subrole,
          node.native_id && record(node.native_id).value,
        ].some(
          (v) =>
            typeof v === 'string' &&
            /^(?:CloseButton|close(?: window| document| tab)?|关闭(?:窗口|文稿|标签页)?|關閉(?:視窗|文件)?|×)$/iu.test(
              v.trim(),
            ),
        )
      )
        controls.push({ name, ref, action: 'click' });
      if (
        node.available_actions.includes('SetValue') &&
        !states.includes('readonly') &&
        ['textfield', 'textarea', 'textbox', 'edit'].includes(String(node.role)) &&
        (node.value ?? '') === ''
      )
        controls.push({ name, ref, action: 'setValue' });
    }
    if (Array.isArray(node.children)) node.children.forEach(visit);
  }
  visit(snapshot.tree!);
  return { window: id, state: randomUUID(), controls, text };
}

export function windowsTarget(view: View | undefined, method: string, args: Record<string, Json>) {
  check(view && (method === 'click' || method === 'setValue'), 'computer_snapshot_required');
  const keys = args.ref !== undefined ? ['ref'] : ['name', 'windowId', 'state'];
  if (method === 'setValue') {
    keys.push('text');
    check(
      typeof args.text === 'string' &&
        args.text.length > 0 &&
        args.text.length <= 8192 &&
        !args.text.includes('\0'),
    );
  }
  check(Object.keys(args).every((k) => keys.includes(k)));
  const matches = view.controls.filter(
    (c) =>
      c.action === method &&
      (args.ref !== undefined
        ? args.ref === c.ref
        : args.name &&
          args.name === c.name &&
          args.windowId === view.window &&
          args.state === view.state),
  );
  check(matches.length === 1, 'computer_target_unavailable');
  return matches[0]!;
}

export function createWindowsComputerTool(
  createExecutor: (scope: string) => Promise<BrowserCodeExecutor>,
  controls: { desktopEnabled?: () => boolean; desktopAccess?: () => Promise<boolean> },
  program: string,
  digest: string,
): ToolDefinition {
  // Bind once, but an optional asset disappearing must not prevent unrelated tools loading.
  let identity: ReturnType<typeof launchIdentity> | undefined;
  try {
    identity = launchIdentity(program, true);
  } catch {
    // Fail closed on use. Recovery requires a new, verified binding.
  }
  const bound = identity;
  return {
    id: 'computer.execute',
    version: '1',
    model: { name: 'computer_execute' },
    description:
      'Run isolated JavaScript against one authorized Windows application by exact process name. Await computer.status(), launch(), snapshot({windowId?}), click({ref}) or setValue({ref,text}) for empty fields. A snapshot lists windows or returns window, state, text and controls. Use only a control from the latest snapshot in this script, then snapshot again to verify. Return the final expression or console.log. Never replay uncertain effects.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['app', 'code'],
      properties: {
        app: { type: 'string', minLength: 1, maxLength: 100 },
        code: { type: 'string', minLength: 1, maxLength: 16384 },
        description: {
          type: 'string',
          maxLength: 120,
          description:
            "Briefly describe this step in the user's language. Omit secrets and private input.",
        },
      },
    },
    async execute(input, context) {
      const { app, code } = input as { app: string; code: string };
      const { signal } = context;
      const session = randomUUID();
      let executor: BrowserCodeExecutor | undefined,
        view: View | undefined,
        pending: Promise<Json> | undefined;
      let uncertain = false,
        count = 0,
        stopped: ToolResult | undefined;
      let computerAction = { kind: 'none', target: '' };
      const failure = (message: string): ToolResult =>
        uncertain
          ? {
              outcome: 'outcome_unknown',
              content:
                'Computer action or cleanup unconfirmed. Inspect before continuing. Do not replay.',
            }
          : {
              outcome: signal.aborted ? 'cancelled' : 'failed',
              content:
                message +
                (count > 1 || ['launch', 'click', 'setValue'].includes(computerAction.kind)
                  ? ' Inspect prior actions before continuing. Do not replay.'
                  : ''),
            };
      async function allowed() {
        signal.throwIfAborted();
        check(controls.desktopEnabled?.() !== false, 'computer_control_disabled');
        if (controls.desktopAccess)
          check(await controls.desktopAccess(), 'computer_access_required');
        check(bound?.digest === digest, 'computer_program_changed');
      }
      async function run(command: string, args: string[], text?: string): Promise<Json> {
        await allowed();
        check(bound, 'computer_program_changed');
        verifyLaunchIdentities([bound]);
        signal.throwIfAborted();
        const changes = ['launch', 'click', 'set-value'].includes(command);
        const result = await new Promise<Json>((resolve, reject) => {
          const child = execFile(
            bound.canonical,
            [command, '--session', session, ...args],
            {
              cwd: dirname(bound.canonical),
              shell: false,
              windowsHide: true,
              timeout: 30000,
              maxBuffer: 2 * 1024 * 1024,
              encoding: 'utf8',
              env: Object.fromEntries(
                Object.entries(process.env).filter(([k]) =>
                  /^(?:SystemRoot|windir|USERPROFILE|LOCALAPPDATA|APPDATA|ProgramData|ProgramFiles|ProgramFiles\(x86\)|TEMP|TMP|HOMEDRIVE|HOMEPATH|USERNAME|USERDOMAIN|PUBLIC|SystemDrive)$/i.test(
                    k,
                  ),
                ),
              ),
            },
            (error, stdout) => {
              signal.removeEventListener('abort', abort);
              try {
                const response = record(JSON.parse(stdout));
                check(response.command === command);
                if (response.ok === false) {
                  const reason = record(response.error);
                  if (record(reason.disposition).delivery === 'not_delivered') uncertain = false;
                  check(
                    false,
                    'computer_native_' +
                      (typeof reason.code === 'string' && /^[A-Z_]+$/.test(reason.code)
                        ? reason.code
                        : 'failed'),
                  );
                }
                check(
                  !error && response.ok === true && response.data != null,
                  'computer_native_failed',
                );
                resolve(response.data);
              } catch (error) {
                reject(error);
              }
            },
          );
          uncertain = changes;
          const abort = () => {
            child.kill();
          };
          signal.addEventListener('abort', abort, { once: true });
          child.stdin?.on('error', () => {
            child.kill();
          });
          child.stdin?.end(text);
        });
        if (command === 'click' || command === 'set-value')
          check(
            record(record(result).disposition).delivery === 'delivered_verified',
            'computer_delivery_unconfirmed',
          );
        uncertain = false;
        return result;
      }
      async function dispatch(method: string, raw: Json): Promise<Json> {
        const args = record(raw);
        const previous = view;
        view = undefined;
        check(++count <= 32, 'computer_action_limit');
        if (method === 'status' || method === 'launch') {
          check(!Object.keys(args).length);
          const data = await run(method, method === 'launch' ? ['--app', app] : []);
          if (count === 1 || method === 'launch') computerAction = { kind: method, target: app };
          if (method === 'launch') return { launched: true };
          return {
            accessibility:
              record(record(record(data).permissions).accessibility).state ?? 'unknown',
          };
        }
        if (method === 'snapshot') {
          check(Object.keys(args).every((k) => k === 'windowId'));
          const list = await run('list-windows', ['--app', app]);
          check(Array.isArray(list), 'computer_windows_unavailable');
          const windows = list.map((item) => {
            const { id, title } = record(item);
            check(typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id) && !id.startsWith('-'));
            return { id, title: typeof title === 'string' ? title : '' };
          });
          if (computerAction.kind === 'none' || computerAction.kind === 'status')
            computerAction = { kind: method, target: app };
          if (args.windowId === undefined && windows.length !== 1) return { windows };
          const win = windows.find((w) => args.windowId === undefined || w.id === args.windowId);
          check(win, 'computer_target_unavailable');
          const data = await run('snapshot', [
            '--app',
            app,
            '--window-id',
            win.id,
            '--compact',
            '--max-depth',
            '25',
          ]);
          view = windowsView(data, win.id);
          return structuredClone(view);
        }
        const target = windowsTarget(previous, method, args);
        if (method === 'click') await run('click', [target.ref]);
        else await run('set-value', [target.ref, '--stdin'], args.text as string);
        computerAction = { kind: method, target: target.name };
        return { delivery: 'delivered_verified' };
      }
      let result: ToolResult;
      try {
        check(
          typeof app === 'string' &&
            /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,99}$/u.test(app) &&
            !/[. ]$/.test(app),
        );
        await allowed();
        executor = await createExecutor(context.executionId);
        const value = await executor.execute({
          code,
          signal,
          call(method, args) {
            if (stopped || pending) throw Error('computer_action_stopped');
            pending = dispatch(method, args)
              .catch((error) => {
                stopped = failure(
                  error instanceof Error && /^(computer_|invalid_computer_)/.test(error.message)
                    ? error.message
                    : 'computer_execution_failed',
                );
                throw Error('computer_action_stopped');
              })
              .finally(() => {
                pending = undefined;
              });
            return pending;
          },
        });
        result = value.failure
          ? failure(value.failure.message)
          : {
              outcome: 'succeeded',
              details: { computerAction },
              content: JSON.stringify({ output: value.output, value: value.value, actions: count }),
            };
      } catch (error) {
        if (error instanceof Error && error.message === 'browser_executor_cleanup_unknown')
          uncertain = true;
        result = failure(
          error instanceof Error && /^(computer_|invalid_computer_)/.test(error.message)
            ? error.message
            : 'computer_execution_failed',
        );
      } finally {
        if (pending) await pending.catch(() => {});
        if (executor && !(await executor.close().catch(() => ({ confirmed: false }))).confirmed) {
          uncertain = true;
          stopped = failure('computer_cleanup_failed');
        }
      }
      return stopped ?? result;
    },
  };
}

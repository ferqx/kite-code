import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { Json, ToolDefinition, ToolResult } from '../extensions';
import type { DesktopPreview } from '../jobs/desktop-preview';
import { launchIdentity, verifyLaunchIdentities } from '../jobs/launch-identity';
import type { BrowserCodeExecutor } from './browser/execute';
import { reviewComputerAction } from './computer-review';
import type { DesktopVisual } from './computer-vision';
import { windowsBrowser } from './windows-browser';
import { calculatorDisplay, verifiedCalculatorKey, windowsCalculator } from './windows-calculator';
import { windowsComputerError } from './windows-computer-error';
import { WindowsVision } from './windows-computer-vision';
import { waitForWindowsText } from './windows-computer-wait';
import { verifyWindowsOwner, windowsTargetIdentity } from './windows-target-identity';

function identityFor(programDigest: string, target: ReturnType<typeof windowsTargetIdentity>) {
  return createHash('sha256')
    .update(JSON.stringify(['win32', programDigest, target.app, target.identity]))
    .digest('hex');
}
export function windowsComputerCapability(
  input: Json,
  programDigest?: string,
  association?: Parameters<typeof windowsTargetIdentity>[1],
  stamp?: Parameters<typeof windowsTargetIdentity>[2],
  resolve?: Parameters<typeof windowsTargetIdentity>[3],
) {
  const app = input && typeof input === 'object' && !Array.isArray(input) ? input.app : null;
  if (typeof app !== 'string' || !validApplication(app) || !programDigest)
    return { hardAllowed: false, denialReason: 'computer_target_unavailable' } as const;
  let target: ReturnType<typeof windowsTargetIdentity>;
  try {
    target = windowsTargetIdentity(app, association, stamp, resolve);
  } catch {
    return { hardAllowed: false, denialReason: 'computer_target_unavailable' } as const;
  }
  return {
    guiSession: 'computer.execute',
    guiTarget: { app: target.app, identity: identityFor(programDigest, target) },
    guiRequestedApp: app,
    safeRead: false,
    effects: ['process', 'external'],
  } as const;
}
function validApplication(app: string) {
  return /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,99}$/u.test(app) && !/[. ]$/.test(app);
}

// Detect explicit legacy invocations, without blocking searches for the package name.
export function invokesWindowsDesktop(command: string) {
  return /(?:^|[;&|(\r\n])\s*(?:call\s+|start-process\s+)?(?:["'](?:[^"'\r\n]*[\\/])?|[^\s"';&|()]*[\\/])?(?:agent-desktop|kite-disclosure|kite-window)(?:\.exe)?["']?(?=\s|$|[;&|)])/i.test(
    command,
  );
}

type Control = { name: string; ref: string; action: string; expanded?: boolean };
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
        controls.push({
          name,
          ref,
          action: 'click',
          ...(node.role === 'menubutton' &&
          node.available_actions.includes('Expand') &&
          (states.includes('collapsed') || states.includes('expanded'))
            ? { expanded: states.includes('expanded') }
            : {}),
        });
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
  const keys = [args.ref !== undefined ? 'ref' : 'name', 'windowId', 'state'];
  if (args.ref === undefined || args.windowId !== undefined || args.state !== undefined)
    check(
      args.windowId === view.window && args.state === view.state,
      'computer_target_unavailable',
    );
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
      (args.ref !== undefined ? args.ref === c.ref : args.name && args.name === c.name),
  );
  check(matches.length === 1, 'computer_target_unavailable');
  return matches[0]!;
}

export function createWindowsComputerTool(
  createExecutor: (scope: string) => Promise<BrowserCodeExecutor>,
  controls: {
    desktopPreview?: DesktopPreview;
    desktopVisual?: DesktopVisual;
    reviewComputer?: boolean;
    desktopEnabled?: () => boolean;
    desktopAccess?: () => Promise<boolean>;
  },
  program: string,
  digest: string,
  disclosureDigest?: string,
): ToolDefinition {
  const vision = controls.desktopVisual ? new WindowsVision(controls.desktopVisual) : undefined;
  // Bind once, but an optional asset disappearing must not prevent unrelated tools loading.
  let identity: ReturnType<typeof launchIdentity> | undefined;
  try {
    identity = launchIdentity(program, true);
  } catch {
    // Fail closed on use. Recovery requires a new, verified binding.
  }
  const bound = identity;
  let disclosure: ReturnType<typeof launchIdentity> | undefined;
  if (disclosureDigest && bound) {
    try {
      const helper = launchIdentity(join(dirname(bound.canonical), 'kite-disclosure.exe'), true);
      if (helper.digest === disclosureDigest) disclosure = helper;
    } catch {
      /* Other desktop actions remain available. */
    }
  }
  return {
    id: 'computer.execute',
    version: '1',
    model: { name: 'computer_execute' },
    description:
      'Run isolated JavaScript against one authorized Windows application by exact process name. For a local browser use app default-browser unless the user named one. To navigate call await computer.launch({url}) with an HTTP(S) address, then snapshot the returned window to verify the page. Never type a URL into the address bar. Await computer.status(), launch(), snapshot({windowId?}), wait({windowId,text,timeoutMs?}) for visible text (1-15000 ms, default 5000; returns a fresh snapshot), click({ref}) or setValue({ref,text}) for empty fields. A snapshot lists windows or returns window, state, text and controls. Use only a control from the latest snapshot in this script, then snapshot again to verify. Return the final expression or console.log. Never replay uncertain effects.' +
      (vision
        ? ' Only with visual:true, request snapshot({windowId,gesture}) for click, doubleClick, rightClick, drag, scroll or press. Use returned imageRef once in the next visual call. Verify afterward.'
        : ''),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['app', 'code'],
      properties: {
        ...(vision
          ? {
              visual: {
                type: 'boolean' as const,
                description:
                  'Allow sending the selected window screenshot to the model or acting on a previous image.',
              },
            }
          : {}),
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
      const visual = (input as { visual?: boolean }).visual === true;
      let observation: Awaited<ReturnType<WindowsVision['capture']>> | undefined;
      let previewWindow: string | undefined;
      const { signal } = context;
      const session = randomUUID();
      const calculator = windowsCalculator(app);
      let browser: ReturnType<typeof windowsBrowser>;
      let display: ReturnType<typeof calculatorDisplay> | undefined;
      let launchedInstance: Json | undefined;
      let browserWindow: string | undefined;
      let executor: BrowserCodeExecutor | undefined,
        view: View | undefined,
        owner: { pid: Json | undefined; instance: Json | undefined } | undefined,
        pending: Promise<Json> | undefined;
      let waitDeadline: number | undefined;
      let uncertain = false,
        count = 0,
        stopped: ToolResult | undefined;
      let computerAction = { kind: 'none', target: '' };
      const failure = (message: string): ToolResult =>
        uncertain
          ? {
              outcome: 'outcome_unknown',
              content:
                (message.startsWith('computer_native_') ? message + ' ' : '') +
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
      let pinned: ReturnType<typeof windowsTargetIdentity> | undefined;
      const accepted = context.dispatchAuthorization?.acceptedGrant;
      function checkTarget() {
        check(accepted, 'computer_target_unavailable');
        const scope = record(accepted.scope);
        const resolved = windowsTargetIdentity(app);
        check(
          accepted?.contractId === 'builtin.gui.session' &&
            scope.tool === 'computer.execute' &&
            scope.app === resolved.app,
          'computer_target_unavailable',
        );
        check(identityFor(digest, resolved) === scope.identity, 'computer_target_unavailable');
        pinned = resolved;
      }
      function expectedImage() {
        return browser?.address?.startsWith('http:') && pinned?.http ? pinned.http : pinned?.launch;
      }
      async function allowed() {
        signal.throwIfAborted();
        check(controls.desktopEnabled?.() !== false, 'computer_control_disabled');
        if (controls.desktopAccess)
          check(await controls.desktopAccess(), 'computer_access_required');
        check(bound?.digest === digest, 'computer_program_changed');
        checkTarget();
      }
      async function run(command: string, args: string[], text?: string): Promise<Json> {
        await allowed();
        check(bound, 'computer_program_changed');
        const image = expectedImage();
        if (image && command === 'launch') args[1] = image;
        if (image && owner && ['click', 'set-value', 'expand', 'snapshot'].includes(command))
          verifyWindowsOwner(owner.pid, image);
        const native = command === 'expand' ? disclosure : bound;
        check(native, 'computer_disclosure_unavailable');
        verifyLaunchIdentities([native]);
        signal.throwIfAborted();
        const timeout =
          waitDeadline === undefined ? 30000 : Math.ceil(waitDeadline - performance.now());
        check(timeout > 0, 'computer_wait_timeout');
        const changes = ['launch', 'click', 'set-value', 'expand'].includes(command);
        const result = await new Promise<Json>((resolve, reject) => {
          const child = execFile(
            native.canonical,
            command === 'expand' ? args : [command, '--session', session, ...args],
            {
              cwd: dirname(bound.canonical),
              shell: false,
              windowsHide: true,
              timeout,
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
                if (
                  waitDeadline !== undefined &&
                  (error?.killed || performance.now() >= waitDeadline)
                )
                  throw Error('computer_wait_timeout');
                const response = record(JSON.parse(stdout));
                check(response.command === command);
                if (response.ok === false) {
                  const reason = record(response.error);
                  const disposition = reason.disposition;
                  if (
                    changes &&
                    disposition &&
                    typeof disposition === 'object' &&
                    !Array.isArray(disposition) &&
                    disposition.delivery === 'not_delivered'
                  )
                    uncertain = false;
                  throw Error(windowsComputerError(reason));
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
          if (changes) uncertain = true;
          const abort = () => {
            child.kill();
          };
          signal.addEventListener('abort', abort, { once: true });
          child.stdin?.on('error', () => {
            child.kill();
          });
          child.stdin?.end(text);
        });
        if (
          command === 'click' &&
          calculator &&
          record(record(result).disposition).delivery === 'delivered_unverified'
        )
          return result;
        if (command === 'click' || command === 'set-value' || command === 'expand')
          check(
            record(record(result).disposition).delivery === 'delivered_verified',
            'computer_delivery_unconfirmed',
          );
        if (changes) uncertain = false;
        return result;
      }
      async function dispatch(method: string, raw: Json, readback = false): Promise<Json> {
        const args = record(raw);
        const previous = view;
        view = undefined;
        if (!readback) check(++count <= 32, 'computer_action_limit');
        if (
          'imageRef' in args ||
          ['drag', 'press', 'scroll', 'doubleClick', 'rightClick'].includes(method)
        ) {
          check(visual && vision && count === 1, 'computer_visual_required');
          await allowed();
          if (controls.reviewComputer && method !== 'scroll' && method !== 'press') {
            await reviewComputerAction(context, { app, method, visual: true, identity: args });
            await allowed();
          }
          const response = await vision.act(context, app, method, args, () => {
            uncertain = true;
          });
          if (response.sent !== true) {
            if (
              [
                'computer_native_POLICY_DENIED',
                'computer_target_unavailable',
                'computer_image_stale',
              ].includes(response.error ?? '')
            )
              uncertain = false;
            throw Error(response.error ?? 'computer_delivery_unknown');
          }
          uncertain = false;
          computerAction = { kind: method === 'click' ? 'point' : method, target: app };
          return { delivery: 'sent_unverified', verify: true };
        }
        if (method === 'status' || method === 'launch') {
          check(Object.keys(args).every((key) => method === 'launch' && key === 'url'));
          if (method === 'launch') {
            const destination = windowsBrowser(app, args.url);
            if (browser && destination && browser.processName !== destination.processName)
              throw Error('computer_browser_changed');
            if (controls.reviewComputer && destination && typeof args.url === 'string')
              await reviewComputerAction(context, {
                app,
                method,
                target: new URL(args.url).origin,
                identity: args,
              });
            browser = destination;
          }
          const data = await run(
            method,
            method === 'launch' ? (browser?.args ?? ['--app', calculator?.launch ?? app]) : [],
          );
          if (count === 1 || method === 'launch') computerAction = { kind: method, target: app };
          if (method === 'launch') {
            if (browser?.address) {
              const receipt = record(data);
              if (!receipt.window || typeof receipt.process_instance !== 'string') {
                uncertain = true;
                throw Error('computer_browser_window_unconfirmed');
              }
              const window = record(receipt.window).id;
              check(typeof window === 'string', 'computer_browser_window_unconfirmed');
              browserWindow = window;
              launchedInstance = receipt.process_instance;
              return {
                browser: browser.processName,
                window,
                navigationRequested: true,
                pageVerified: false,
              };
            }
            if (calculator) {
              const receipt = record(data);
              launchedInstance = receipt.process_instance;
              check(
                typeof launchedInstance === 'string' && receipt.window,
                'computer_window_unavailable',
              );
              return {
                launched: true,
                window: record(receipt.window).id ?? null,
                delivery: record(receipt.disposition).delivery ?? null,
              };
            }
            return { launched: true };
          }
          return {
            accessibility:
              record(record(record(data).permissions).accessibility).state ?? 'unknown',
          };
        }
        if (method === 'wait') {
          if (['none', 'status', 'snapshot'].includes(computerAction.kind))
            computerAction = { kind: method, target: app };
          try {
            return await waitForWindowsText(
              args,
              signal,
              async (windowId, deadline) => {
                waitDeadline = deadline;
                const observed = await dispatch('snapshot', { windowId }, true);
                return { view: observed, owner };
              },
              previous?.window === args.windowId ? owner : undefined,
            );
          } finally {
            waitDeadline = undefined;
          }
        }
        if (method === 'snapshot') {
          check(Object.keys(args).every((k) => k === 'windowId' || k === 'gesture'));
          if (args.gesture !== undefined)
            check(visual && vision && !observation && count === 1, 'computer_visual_required');
          browser ??= windowsBrowser(app);
          check(pinned, 'computer_target_unavailable');
          const processName = pinned.http ? (browser?.processName ?? pinned.app) : pinned.app;
          const list = await run('list-windows', ['--app', processName]);
          check(Array.isArray(list), 'computer_windows_unavailable');
          const windows = list.map((item) => {
            const { id, title, pid } = record(item);
            const image = expectedImage();
            if (image) verifyWindowsOwner(pid, image);
            check(typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id) && !id.startsWith('-'));
            return { id, title: typeof title === 'string' ? title : '' };
          });
          if (computerAction.kind === 'none' || computerAction.kind === 'status')
            computerAction = { kind: method, target: app };
          const windowId = args.windowId ?? browserWindow;
          if (browserWindow) check(windowId === browserWindow, 'computer_target_unavailable');
          if (windowId === undefined && windows.length !== 1) return { windows };
          const win = windows.find((w) => windowId === undefined || w.id === windowId);
          check(win, 'computer_target_unavailable');
          const nativeWindow = record(list[windows.indexOf(win)]);
          if (launchedInstance)
            check(
              nativeWindow.process_instance === launchedInstance,
              'computer_target_unavailable',
            );
          owner = { pid: nativeWindow.pid, instance: nativeWindow.process_instance };
          const data = await run('snapshot', [
            '--app',
            processName,
            '--window-id',
            win.id,
            '--compact',
            '--max-depth',
            '25',
          ]);
          view = windowsView(data, win.id);
          if (calculator) display = calculatorDisplay(record(data).tree!);
          if (!readback && controls.desktopVisual) {
            const target = {
              ...owner,
              app,
              processName,
              windowId: win.id,
              sessionId: context.sessionId,
            };
            await allowed();
            if (args.gesture !== undefined && vision) {
              observation = await vision.capture(context, target, args.gesture);
              return { ...structuredClone(view), ...observation.info };
            }
            if (controls.desktopPreview && previewWindow !== win.id) {
              previewWindow = win.id;
              await controls
                .desktopVisual({ ...target, action: 'preview', jobId: context.executionId }, signal)
                .catch(() => {});
            }
          }
          return structuredClone(view);
        }
        const target = windowsTarget(previous, method, args);
        if (controls.reviewComputer && !calculator) {
          await reviewComputerAction(context, {
            app,
            method,
            target: target.name,
            window: previous?.window,
            state: previous?.state,
            value: typeof args.text === 'string' ? args.text : undefined,
            identity: args,
          });
          await allowed();
        }
        if (method === 'click' && target.expanded === false && disclosure) {
          check(
            previous &&
              /^w-[0-9]+$/.test(previous.window) &&
              owner &&
              typeof owner.pid === 'number' &&
              Number.isSafeInteger(owner.pid) &&
              owner.pid > 0 &&
              typeof owner.instance === 'string' &&
              /^windows-proc-v1:\d+:\d+$/.test(owner.instance) &&
              !/\p{Cc}/u.test(target.name) &&
              Buffer.byteLength(target.name) <= 4096 &&
              previous.controls.filter((c) => c.action === 'click' && c.name === target.name)
                .length === 1,
            'computer_target_unavailable',
          );
          await run(
            'expand',
            [previous.window.slice(2), String(owner.pid), owner.instance],
            target.name,
          );
        } else if (method === 'click') {
          await run('click', [target.ref]);
          if (uncertain && calculator && previous && display && owner) {
            const before = display;
            const instance = owner.instance;
            check(typeof instance === 'string', 'computer_target_unavailable');
            const observed = await dispatch('snapshot', { windowId: previous.window }, true);
            check(
              owner.instance === instance && verifiedCalculatorKey(before, target.ref, display),
              'computer_delivery_unconfirmed',
            );
            uncertain = false;
            computerAction = { kind: method, target: target.name };
            return { delivery: 'delivered_verified', view: observed };
          }
        } else await run('set-value', [target.ref, '--stdin'], args.text as string);
        computerAction = { kind: method, target: target.name };
        return { delivery: 'delivered_verified' };
      }
      let result: ToolResult;
      try {
        check(typeof app === 'string' && validApplication(app));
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
        if (previewWindow)
          await controls
            .desktopPreview?.({
              phase: 'end',
              jobId: context.executionId,
              sessionId: context.sessionId,
            })
            .catch(() => {});
        if (executor && !(await executor.close().catch(() => ({ confirmed: false }))).confirmed) {
          uncertain = true;
          stopped = failure('computer_cleanup_failed');
        }
      }
      if (observation && !stopped && result.outcome === 'succeeded') {
        result.artifactRefs = [observation.artifact];
        result.modelImages = [observation.artifact];
        result.content = JSON.stringify({ ...JSON.parse(result.content), ...observation.info });
      }
      return stopped ?? result;
    },
  };
}

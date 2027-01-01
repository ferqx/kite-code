import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Json, ToolDefinition, ToolResult } from '../extensions';
import type { DesktopPreview } from '../jobs/desktop-preview';
import { launchIdentity, verifyLaunchIdentities } from '../jobs/launch-identity';
import type { BrowserCodeExecutor } from './browser/execute';
import { type BatchGuard, computerBatch } from './computer-batch';
import { reviewComputerAction } from './computer-review';
import { ComputerTrace } from './computer-trace';
import type { DesktopVisual } from './computer-vision';
import { windowsBrowser } from './windows-browser';
import { calculatorDisplay, verifiedCalculatorKey, windowsCalculator } from './windows-calculator';
import {
  actionCommand,
  alreadySatisfied,
  batchWindowView,
  check,
  checkPostState,
  checkWindowsPointerMethod,
  controlAutomationId,
  currentControl,
  exactKeys,
  findControls,
  mutations,
  pinWindowsOwner,
  propertyName,
  propertyReceipt,
  record,
  selectedWindowsApps,
  snapshotFlags,
  type View,
  verifyIntervalInput,
  windowsButton,
  windowsDisplays,
  windowsSurfaces,
  windowsTarget,
  windowsView,
  windowsWindowInfo,
} from './windows-computer-controls';
import { windowsComputerError } from './windows-computer-error';
import {
  confirmLateSubmission,
  formPoint,
  formSubmission,
  observedButtonDelivery,
  rememberButtonRow,
  reviewForm,
  windowIdentity,
} from './windows-computer-form';
import { windowPlacement } from './windows-computer-placement';
import { WindowsVision } from './windows-computer-vision';

import {
  type CountText,
  waitForWindowsCondition,
  waitForWindowsText,
} from './windows-computer-wait';
import { verifyWindowsOwner, windowsTargetIdentity } from './windows-target-identity';

export { windowsTarget, windowsView } from './windows-computer-controls';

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
      // A read that started before the original operation settled cannot
      // attest to a later observation, even if its receipt arrived later.
      const started = process.hrtime.bigint().toString();
      const { app, code } = input as { app: string; code: string };
      const trace = new ComputerTrace(context, 'win32');
      const visual = (input as { visual?: boolean }).visual === true;
      let observation: Awaited<ReturnType<WindowsVision['capture']>> | undefined;
      let previewWindow: string | undefined;
      const { signal } = context;
      const session = randomUUID();
      const evidenceSession = randomUUID();
      let directory: string | undefined;
      const refs = new Map<string, string>();
      const owners = new Map<string, { pid: number; instance: string }>();
      function nativeRef(token: Json | undefined) {
        const native = typeof token === 'string' && refs.get(token);
        check(native, 'computer_target_unavailable');
        return native;
      }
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
      let placementSnapshot: Record<string, Json> | undefined;
      let buttonSnapshot: View | undefined;
      let inputAttempted = false;
      let uncertain = false,
        count = 0,
        stopped: ToolResult | undefined;
      let computerAction = { kind: 'none', target: '' };
      let readOnlySnapshot: Record<string, Json> | undefined;
      let mixedObservations = false;
      let fullObservation: View | undefined;
      let clickScope: Record<string, Json> | undefined;
      let deliveredClick: Record<string, Json> | undefined;
      let batchGuard: BatchGuard | undefined;
      let batchSubmission: ReturnType<typeof formSubmission> | undefined;
      let recording: ReturnType<typeof reviewForm> | undefined;
      function scopeFor(windowId: string) {
        const observed = owners.get(windowId);
        if (!observed || !context.runId || !pinned) return;
        return {
          app,
          windowId,
          windowIdentity: windowIdentity(
            context.sessionId,
            context.runId,
            app,
            identityFor(digest, pinned),
            windowId,
            observed.pid,
            observed.instance,
          ),
        };
      }
      const failure = (message: string): ToolResult =>
        uncertain
          ? {
              outcome: 'outcome_unknown',
              content:
                (message.startsWith('computer_native_') ? `${message} ` : '') +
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
      async function run(
        command: string,
        args: string[],
        text?: string,
        preflight?: () => void,
        evidence: boolean | string = false,
      ): Promise<Json> {
        await allowed();
        check(bound, 'computer_program_changed');
        const image = expectedImage();
        if (image && command === 'launch') args[1] = image;
        const changes = mutations.has(command);
        if (changes && deliveredClick) throw Error('computer_native_delivered_unverified');
        if (changes) inputAttempted = true;
        if (
          image &&
          owner &&
          command !== 'launch' &&
          (changes || ['snapshot', 'get', 'is', 'wait'].includes(command))
        )
          verifyWindowsOwner(owner.pid, image);
        const native = command === 'disclosure' ? disclosure : bound;
        check(native, 'computer_disclosure_unavailable');
        verifyLaunchIdentities([native]);
        signal.throwIfAborted();
        const timeout =
          waitDeadline === undefined ? 30000 : Math.ceil(waitDeadline - performance.now());
        check(timeout > 0, 'computer_wait_timeout');
        check(directory);
        const home = join(directory, 'state');
        const result = await new Promise<Json>((resolve, reject) => {
          preflight?.();
          const child = execFile(
            native.canonical,
            command === 'disclosure'
              ? args
              : [
                  command,
                  '--session',
                  typeof evidence === 'string' ? evidence : evidence ? evidenceSession : session,
                  ...args,
                ],
            {
              cwd: dirname(bound.canonical),
              shell: false,
              windowsHide: true,
              timeout: evidence ? Math.min(timeout, 2500) : timeout,
              maxBuffer: 2 * 1024 * 1024,
              encoding: 'utf8',
              env: {
                AGENT_DESKTOP_HOME: home,
                ...Object.fromEntries(
                  Object.entries(process.env).filter(([k]) =>
                    /^(?:SystemRoot|windir|USERPROFILE|LOCALAPPDATA|APPDATA|ProgramData|ProgramFiles|ProgramFiles\(x86\)|TEMP|TMP|HOMEDRIVE|HOMEPATH|USERNAME|USERDOMAIN|PUBLIC|SystemDrive)$/i.test(
                      k,
                    ),
                  ),
                ),
              },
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
                check(response.command === (command === 'disclosure' ? 'expand' : command));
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
                  if (waitDeadline !== undefined && reason.code === 'TIMEOUT')
                    throw Error('computer_wait_timeout');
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
        if (changes && command !== 'launch' && command !== 'disclosure')
          check(record(result).action === command, 'computer_delivery_unconfirmed');
        if (
          command === 'click' &&
          record(record(result).disposition).delivery === 'delivered_unverified'
        )
          return result;
        if (changes && command !== 'launch' && !alreadySatisfied(record(result))) {
          const delivery = record(record(result).disposition).delivery;
          check(
            delivery === 'delivered_verified',
            delivery === 'delivered_unverified'
              ? 'computer_native_delivered_unverified'
              : 'computer_delivery_unconfirmed',
          );
          checkPostState(command, record(result));
          if (command === 'type' && args.includes('--interval-ms')) {
            check(text !== undefined, 'computer_delivery_unconfirmed');
            // UIA may verify the keystroke delivery while returning only
            // role/enabled in post_state. Read the exact same qualified ref,
            // with the original owner and permission checks still in force.
            let data = record(result);
            if (data.post_state && record(data.post_state).value === undefined) {
              const ref = args[0]!;
              const actual = record(
                propertyReceipt(
                  'get',
                  ref,
                  'value',
                  await run('get', [ref, '--property', 'value']),
                ),
              );
              data = { ...data, post_state: { ...record(data.post_state), value: actual.value! } };
            }
            verifyIntervalInput(data, text, Number(args[args.indexOf('--interval-ms') + 1]));
          }
        }
        if (changes && (!preflight || command === 'click')) uncertain = false;
        return result;
      }
      async function confirmWindow(id: string) {
        const { windows } = record(await dispatch('listWindows', {}, true));
        check(Array.isArray(windows), 'computer_target_unavailable');
        const matches = windows.filter((item) => record(item).id === id);
        check(matches.length === 1, 'computer_target_unavailable');
        return record(matches[0]);
      }
      async function confirmOwner(observed: View) {
        const win = await confirmWindow(observed.window);
        const current = owners.get(observed.window);
        check(
          current && owner?.pid === current.pid && owner.instance === current.instance,
          'computer_target_unavailable',
        );
        return win;
      }
      async function inspectForm(observed: View, target?: Parameters<typeof formPoint>[3]) {
        if (!pinned || pinned.http || calculator || observed.surface !== 'window') return;
        try {
          const before = await confirmOwner(observed);
          const snapshot = await run(
            'snapshot',
            [
              '--app',
              pinned.app,
              '--window-id',
              observed.window,
              '--max-depth',
              '128',
              '--include-bounds',
            ],
            undefined,
            undefined,
            true,
          );
          const after = await confirmWindow(observed.window);
          check(JSON.stringify(before) === JSON.stringify(after), 'computer_target_unavailable');
          if (target && batchGuard) {
            const actual = batchWindowView(windowsView(snapshot, observed.window));
            check(
              actual.lines.filter((l) => l === batchGuard!.requireText).length === 1 &&
                !actual.lines.some((l) => l.includes(batchGuard!.expectText)) &&
                batchGuard.edits.every((edit) => {
                  const fields = actual.controls.filter((c) => c.name === edit.name);
                  return (
                    fields.length === 1 &&
                    (edit.action === 'setValue'
                      ? fields[0]!.value === edit.text
                      : fields[0]!.checked === (edit.action === 'check'))
                  );
                }),
              'computer_batch_window_changed',
            );
          }
          return formPoint(snapshot, observed.window, before, target);
        } catch {
          signal.throwIfAborted();
          return;
        }
      }
      async function dispatch(
        method: string,
        raw: Json,
        readback = false,
        match?: CountText,
      ): Promise<Json> {
        const args = record(raw);
        const previous = view;
        if (
          deliveredClick &&
          ![
            'snapshot',
            'find',
            'get',
            'is',
            'wait',
            'waitFor',
            'listApps',
            'listWindows',
            'listDisplays',
            'listSurfaces',
            'status',
            'permissions',
            'version',
          ].includes(method)
        )
          throw Error('computer_native_delivered_unverified');
        if (
          ![
            'find',
            'get',
            'is',
            'status',
            'permissions',
            'version',
            'listApps',
            'listDisplays',
            'listWindows',
            'listSurfaces',
            'waitFor',
          ].includes(method)
        )
          view = undefined;
        if (!readback) check(++count <= 32, 'computer_action_limit');
        if (
          (method === 'doubleClick' || method === 'rightClick') &&
          'ref' in args &&
          !('imageRef' in args)
        ) {
          const send = controls.desktopVisual;
          check(
            visual && send && vision && !observation && !inputAttempted,
            'computer_visual_required',
          );
          check(
            previous && previous === buttonSnapshot && owner && pinned && !pinned.http,
            'computer_target_unavailable',
          );
          const { name, buttonHash, coords } = windowsButton(previous, args);
          const target = {
            ...owner,
            app,
            processName: pinned.app,
            windowId: previous.window,
            sessionId: context.sessionId,
            jobId: context.executionId,
            buttonHash,
            coords,
            action: method,
          };
          const verify = async () => {
            await confirmOwner(previous);
            const native = nativeRef(args.ref);
            const receipt = record(
              propertyReceipt(
                'get',
                native,
                'bounds',
                await run('get', [native, '--property', 'bounds']),
              ),
            );
            const { x, y, width, height } = record(receipt.value);
            check(
              JSON.stringify([x, y, width, height]) === JSON.stringify(coords),
              'computer_target_unavailable',
            );
            await allowed();
          };
          await verify();
          const proof = await send({ ...target, inspectButton: true }, signal);
          check(proof.token && !proof.error, 'computer_target_unavailable');
          await reviewComputerAction(context, {
            app,
            method,
            visual: true,
            requireReview: true,
            target: name,
            window: previous.window,
            state: previous.state,
            identity: { ...args, buttonHash, coords, proof: proof.token },
          });
          await verify();
          uncertain = true;
          inputAttempted = true;
          const reply = await send({ ...target, token: proof.token }, signal);
          if (reply.sent !== true) {
            if (
              [
                'computer_native_POLICY_DENIED',
                'computer_image_stale',
                'computer_target_unavailable',
              ].includes(reply.error ?? '')
            )
              uncertain = false;
            throw Error(reply.error ?? 'computer_delivery_unknown');
          }
          uncertain = false;
          computerAction = { kind: method, target: name };
          return { delivery: 'sent_unverified', verify: true };
        }
        checkWindowsPointerMethod(method, args);
        if (
          'imageRef' in args ||
          ['drag', 'press', 'doubleClick', 'rightClick'].includes(method) ||
          (method === 'scroll' && !('ref' in args) && !('name' in args))
        ) {
          check(visual && vision && count === 1, 'computer_visual_required');
          await allowed();
          if (controls.reviewComputer && method !== 'scroll' && method !== 'press') {
            await reviewComputerAction(context, { app, method, visual: true, identity: args });
            await allowed();
          }
          const response = await vision.act(context, app, method, args, () => {
            inputAttempted = true;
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
        if (method === 'permissions' || method === 'version') {
          exactKeys(args, []);
          const data = record(await run(method, []));
          if (method === 'version') {
            check(
              data.os === 'windows' &&
                typeof data.version === 'string' &&
                typeof data.target === 'string',
            );
            return { os: data.os, version: data.version, target: data.target };
          }
          const result: Record<string, Json> = {};
          for (const key of ['accessibility', 'automation', 'screen_recording']) {
            const state = record(data[key]).state;
            check(typeof state === 'string');
            result[key] = { state };
          }
          return result;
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
            const receipt = record(data);
            if (typeof receipt.process_instance === 'string' && receipt.process_instance)
              launchedInstance = receipt.process_instance;
            else {
              uncertain = true;
              throw Error('computer_window_unavailable');
            }
            return { launched: true };
          }
          return {
            accessibility:
              record(record(record(data).permissions).accessibility).state ?? 'unknown',
          };
        }
        if (method === 'get' || method === 'is') {
          const property = propertyName(method, args);
          currentControl(previous, args.ref);
          const ref = nativeRef(args.ref);
          await confirmOwner(previous!);
          return propertyReceipt(
            method,
            ref,
            property,
            await run(method, [ref, '--property', property]),
          );
        }
        if (method === 'waitFor' && args.text === undefined) {
          await allowed();
          try {
            return await waitForWindowsCondition(
              args,
              signal,
              previous,
              nativeRef,
              async (command, argv) => {
                check(previous, 'computer_snapshot_required');
                await confirmOwner(previous);
                return run(command, argv);
              },
              (query, params) => dispatch(query, params, true),
              (deadline) => {
                waitDeadline = deadline;
              },
              (anchor, candidate) => {
                const original = owners.get(anchor),
                  next = owners.get(candidate);
                return (
                  !!original && original.pid === next?.pid && original.instance === next.instance
                );
              },
            );
          } finally {
            waitDeadline = undefined;
          }
        }
        if (method === 'wait' || method === 'waitFor') {
          if (method === 'wait') check(args.count === undefined);
          if (['none', 'status', 'snapshot'].includes(computerAction.kind))
            computerAction = { kind: method, target: app };
          try {
            return await waitForWindowsText(
              args,
              signal,
              async (windowId, deadline, match) => {
                waitDeadline = deadline;
                const observed = await dispatch('snapshot', { windowId }, true, match);
                return { view: observed, owner };
              },
              previous?.window === args.windowId ? owner : undefined,
            );
          } finally {
            waitDeadline = undefined;
          }
        }
        if (method === 'find') {
          const { windowId, surface, root } = args;
          check(typeof windowId === 'string');
          await dispatch(
            'snapshot',
            {
              windowId,
              ...(surface !== undefined ? { surface } : {}),
              ...(root !== undefined ? { root } : {}),
            },
            true,
          );
          const observed = view as View | undefined;
          check(observed, 'computer_snapshot_required');
          const found = findControls(observed, args);
          if (found.truncated) {
            view = undefined;
            refs.clear();
          }
          return found;
        }
        if (
          method === 'snapshot' ||
          method === 'listApps' ||
          method === 'listDisplays' ||
          method === 'listWindows' ||
          method === 'listSurfaces'
        ) {
          if (method === 'listWindows' || method === 'listApps') exactKeys(args, []);
          if (method === 'listSurfaces' || method === 'listDisplays') {
            exactKeys(args, ['windowId']);
            check(typeof args.windowId === 'string');
          }
          if (args.root !== undefined) {
            check(
              previous &&
                previous.window === args.windowId &&
                previous.surface === (args.surface ?? 'window'),
              'computer_target_unavailable',
            );
            currentControl(previous, args.root);
          }
          const flags = snapshotFlags(
            args,
            args.root === undefined ? undefined : nativeRef(args.root),
          );
          if (args.gesture !== undefined)
            check(visual && vision && !observation && count === 1, 'computer_visual_required');
          browser ??= windowsBrowser(app);
          check(pinned, 'computer_target_unavailable');
          const processName = pinned.http ? (browser?.processName ?? pinned.app) : pinned.app;
          if (method === 'listApps') {
            const inventory = await run('list-apps', ['--app', processName]);
            const image = expectedImage();
            check(image, 'computer_target_unavailable');
            return selectedWindowsApps(
              inventory,
              processName,
              launchedInstance,
              (pid, instance) => {
                verifyWindowsOwner(pid, image);
                for (const prior of owners.values())
                  check(
                    prior.pid !== pid || prior.instance === instance,
                    'computer_target_unavailable',
                  );
              },
            );
          }
          const list = await run('list-windows', ['--app', processName]);
          check(Array.isArray(list), 'computer_windows_unavailable');
          const windows = list.map((item) => {
            const { id, title, pid, process_instance } = record(item);
            const image = expectedImage();
            if (image) verifyWindowsOwner(pid, image);
            check(typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id) && !id.startsWith('-'));
            pinWindowsOwner(owners, id, pid, process_instance);
            return {
              id,
              title: typeof title === 'string' ? title : '',
              ...windowsWindowInfo(record(item)),
            };
          });
          if (computerAction.kind === 'none' || computerAction.kind === 'status')
            computerAction = { kind: method, target: app };
          const candidates = windows.filter(
            (w) =>
              (!browserWindow || w.id === browserWindow) &&
              (!launchedInstance || owners.get(w.id)?.instance === launchedInstance),
          );
          if (method === 'listWindows') return { windows: candidates };
          const windowId = args.windowId ?? browserWindow;
          if (browserWindow) check(windowId === browserWindow, 'computer_target_unavailable');
          if (windowId === undefined && candidates.length !== 1) return { windows: candidates };
          const win = candidates.find((w) => windowId === undefined || w.id === windowId);
          check(win, 'computer_target_unavailable');
          const nativeWindow = record(list[windows.indexOf(win)]);
          if (launchedInstance)
            check(
              nativeWindow.process_instance === launchedInstance,
              'computer_target_unavailable',
            );
          if (method === 'listDisplays') {
            check(
              /^w-\d+$/.test(win.id) &&
                windows.filter((w) => w.id === win.id).length === 1 &&
                /^windows-proc-v1:\d+:\d+$/.test(owners.get(win.id)!.instance),
              'computer_target_unavailable',
            );
            // confirmWindow re-enumerates the resolved executable and matches
            // the exact original HWND, PID and process generation via owners.
            const displays = await windowsDisplays(
              win,
              () => run('list-displays', []),
              () => confirmWindow(win.id),
            );
            return { windowId: win.id, displays };
          }
          if (method === 'listSurfaces') {
            const data = record(
              await run('list-surfaces', ['--app', processName, '--window-id', win.id]),
            );
            const result = windowsSurfaces(data, win.id, nativeWindow.pid, !!browserWindow);
            await confirmWindow(win.id);
            return result;
          }
          owner = { pid: nativeWindow.pid, instance: nativeWindow.process_instance };
          const data = await run('snapshot', [
            '--app',
            processName,
            '--window-id',
            win.id,
            ...(match ? ['--max-depth', '128'] : flags),
          ]);
          const confirmed = await confirmWindow(win.id);
          refs.clear();
          view = windowsView(
            data,
            win.id,
            refs,
            typeof args.surface === 'string' ? args.surface : 'window',
            args.skeleton === true,
            match,
          );
          placementSnapshot =
            !readback &&
            args.root === undefined &&
            !args.skeleton &&
            !args.interactiveOnly &&
            args.gesture === undefined &&
            args.maxDepth === undefined &&
            view.surface === 'window' &&
            JSON.stringify(win) === JSON.stringify(confirmed)
              ? win
              : undefined;
          buttonSnapshot = placementSnapshot && args.includeBounds === true ? view : undefined;
          fullObservation =
            args.root === undefined &&
            !args.skeleton &&
            !args.interactiveOnly &&
            args.gesture === undefined &&
            args.maxDepth === undefined &&
            view.surface === 'window' &&
            view.complete &&
            JSON.stringify(win) === JSON.stringify(confirmed)
              ? view
              : undefined;
          if (method === 'snapshot' && !readback) {
            const proof = placementSnapshot && view.complete ? scopeFor(win.id) : undefined;
            if (
              !proof ||
              (readOnlySnapshot && proof.windowIdentity !== readOnlySnapshot.windowIdentity)
            )
              mixedObservations = true;
            readOnlySnapshot = proof;
          }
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
        if (['moveWindow', 'resizeWindow', 'restore', 'maximize', 'minimize'].includes(method)) {
          const selected = previous && owners.get(previous.window);
          const plan = windowPlacement(method, args, previous, placementSnapshot, selected);
          check(previous && selected && pinned, 'computer_target_unavailable');
          const id = previous.window;
          plan.verify(await confirmWindow(id));
          if (plan.unchanged) return { delivery: 'not_delivered', alreadyInState: true };
          const { x, y, width, height } = plan.to;
          await reviewComputerAction(context, {
            app,
            method,
            window: id,
            state: previous.state,
            requireReview: true,
            target:
              plan.changeState && method !== 'restore'
                ? `${method} ${id}`
                : `${method} ${id} (${x}, ${y}) ${width} × ${height}`,
            identity: { ...args, from: plan.from, to: plan.to, ...selected },
          });
          await allowed();
          const current = await confirmWindow(id);
          const processName = pinned.http ? (browser?.processName ?? pinned.app) : pinned.app;
          const receipt = await run(
            plan.command,
            ['--app', processName, ...plan.argv],
            undefined,
            () => plan.verify(current),
          );
          plan.receipt(receipt);
          const bounds = plan.verify(await confirmWindow(id), true);
          uncertain = false;
          computerAction = { kind: method, target: app };
          return {
            delivery: 'delivered_verified',
            windowId: id,
            ...(method === 'minimize' ? { minimized: true } : { bounds }),
            ...(method === 'maximize' ? { maximized: true } : {}),
          };
        }
        const target = windowsTarget(previous, method, args);
        const native = nativeRef(target.ref);
        const paced = method === 'type' && args.intervalMs !== undefined;
        const actionScope = previous && scopeFor(previous.window);
        const button = method === 'click' && target.role === 'button' && !calculator;
        const editing = ['setValue', 'type', 'toggle', 'check', 'uncheck'].includes(method);
        const observeTarget = async () => {
          if (!previous || (!button && !editing) || !target.name || calculator || pinned?.http)
            return;
          try {
            const { value: bounds } = record(
              propertyReceipt(
                'get',
                native,
                'bounds',
                await run('get', [native, '--property', 'bounds']),
              ),
            );
            if (!bounds) return;
            return await inspectForm(previous, {
              role: target.role,
              name: target.name,
              bounds,
              nativeId: controlAutomationId(target),
              marker: batchGuard?.requireText,
              method,
              text: typeof args.text === 'string' ? args.text : undefined,
            });
          } catch {
            signal.throwIfAborted();
            return;
          }
        };
        const before = await observeTarget();
        const form =
          actionScope &&
          reviewForm(actionScope.windowIdentity, previous === fullObservation ? before : undefined);
        const evidence = button && before?.field && form?.evidence;
        const previousRow =
          button && actionScope ? before?.changedRow?.(actionScope.windowIdentity) : undefined;
        const buttonId = button && controlAutomationId(target);
        const submission =
          actionScope && buttonId
            ? formSubmission(actionScope.windowIdentity, buttonId, batchGuard?.requireText)
            : undefined;
        if (batchGuard) {
          check(
            before?.field && previous === fullObservation && (!button || submission),
            'computer_batch_window_changed',
          );
          if (button) batchSubmission = submission;
        }
        submission?.available();
        if (paced || (controls.reviewComputer && (!calculator || method !== 'click'))) {
          await reviewComputerAction(context, {
            app,
            method,
            ...(paced ? { requireReview: true } : {}),
            target: method === 'select' ? `${target.name} ${args.value}` : target.name,
            window: previous?.window,
            state: previous?.state,
            value: typeof args.text === 'string' ? args.text : undefined,
            identity: args,
            ...(button && before?.observedRow ? { observedRow: before.observedRow } : {}),
            ...(previousRow ? { previousRow } : {}),
            ...(before?.numericRelation && form ? { numericRelation: before.numericRelation } : {}),
            ...(evidence
              ? {
                  formEvidence: evidence,
                  comparisonText: form?.comparisonText,
                  numericRelation: form?.numericRelation,
                }
              : {}),
          });
          await allowed();
          if (
            batchGuard ||
            (button && before?.observedRow) ||
            previousRow ||
            evidence ||
            (form && editing && before?.expected)
          ) {
            const fresh = await observeTarget();
            check(
              fresh &&
                fresh.fingerprint === before?.fingerprint &&
                fresh.field === before.field &&
                form?.valid(),
              'computer_target_unavailable',
            );
          }
        }
        await confirmOwner(previous!);
        recording = form;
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
            'disclosure',
            [previous.window.slice(2), String(owner.pid), owner.instance],
            target.name,
          );
        } else if (method === 'click') {
          clickScope = actionScope && { ...actionScope, target: target.name };
          await run(
            'click',
            [native],
            undefined,
            evidence || batchGuard ? submission?.reserve : submission?.available,
          );
          if (button && actionScope)
            rememberButtonRow(actionScope.windowIdentity, before?.observedRow);
          if (uncertain && button && previous) {
            // The native action was delivered, but no application-level outcome
            // was attested. Only observe the original instance. Never retry.
            let after = await inspectForm(previous);
            if (before && after?.fingerprint === before.fingerprint) {
              await new Promise<void>((resolve) => setTimeout(resolve, 250));
              signal.throwIfAborted();
              after = await inspectForm(previous);
            }
            const receipt = observedButtonDelivery(before, after);
            deliveredClick = { ...actionScope, kind: method, target: target.name, ...receipt };
            computerAction = { kind: method, target: target.name };
            uncertain = false;
            form?.record();
            recording = undefined;
            return receipt;
          }
          if (uncertain && calculator && previous && display && owner) {
            const before = display;
            const instance = owner.instance;
            check(typeof instance === 'string', 'computer_target_unavailable');
            const observed = await dispatch('snapshot', { windowId: previous.window }, true);
            check(
              owner.instance === instance && verifiedCalculatorKey(before, native, display),
              'computer_delivery_unconfirmed',
            );
            uncertain = false;
            computerAction = { kind: method, target: target.name };
            return { delivery: 'delivered_verified', view: observed };
          }
          check(!uncertain, 'computer_native_delivered_unverified');
        } else {
          const { command, argv } = actionCommand(method, native, args);
          if (method === 'type' || method === 'setValue') {
            const live = record(
              propertyReceipt(
                'get',
                native,
                'value',
                await run('get', [native, '--property', 'value']),
              ),
            );
            check(
              live.value === '' || (!paced && live.value === null),
              'computer_target_unavailable',
            );
          }
          const receipt = record(
            await run(command, argv, typeof args.text === 'string' ? args.text : undefined),
          );
          if (alreadySatisfied(receipt)) {
            recording = undefined;
            return { delivery: 'not_delivered', alreadyInState: true };
          }
        }
        form?.record(before?.expected && previous ? await inspectForm(previous) : undefined);
        recording = undefined;
        clickScope = undefined;
        computerAction = { kind: method, target: target.name };
        // Windows can update a native selection without notifying the application's
        // event handlers. Preserve the scope of the native verification.
        return method === 'select'
          ? {
              delivery: 'delivered_verified',
              verification: 'native_selection',
              applicationEffect: 'unverified',
            }
          : { delivery: 'delivered_verified' };
      }
      const batch = computerBatch({
        context,
        trace,
        app,
        platform: 'win32',
        dispatch,
        authorize: allowed,
        async readWindows(ids) {
          check(pinned && !pinned.http && !calculator && !visual, 'computer_target_unavailable');
          const processName = pinned.app;
          view = undefined;
          refs.clear();
          mixedObservations = true;
          count += ids.length;
          check(count <= 32, 'computer_action_limit');
          const result = await trace.snapshots(ids, async (id) => {
            const observed = owners.get(id);
            check(observed && /^w-\d+$/.test(id), 'computer_target_unavailable');
            const data = await run(
              'snapshot',
              ['--app', processName, '--window-id', id, '--max-depth', '128'],
              undefined,
              undefined,
              randomUUID(),
            );
            return batchWindowView(windowsView(data, id)).lines;
          });
          const { windows } = record(await dispatch('listWindows', {}, true));
          check(
            Array.isArray(windows) &&
              ids.every((id) => windows.filter((w) => record(w).id === id).length === 1),
            'computer_batch_window_changed',
          );
          return result;
        },
        window(id) {
          const target = owners.get(id);
          check(
            view &&
              view === fullObservation &&
              view.window === id &&
              pinned &&
              target &&
              !visual &&
              !calculator &&
              !pinned.http,
            'computer_batch_window_changed',
          );
          return {
            ...batchWindowView(view),
            identity: JSON.stringify([
              identityFor(digest, pinned),
              id,
              target.pid,
              target.instance,
            ]),
          };
        },
        guard(value) {
          batchGuard = value;
        },
        verified(gone) {
          batchSubmission?.complete(gone);
          batchSubmission = undefined;
          deliveredClick = undefined;
          clickScope = undefined;
        },
        late(id, button, marker) {
          const scope = scopeFor(id);
          const controls = view?.controls.filter((c) => c.role === 'button' && c.name === button);
          if (scope && controls?.length === 1) {
            const nativeId = controlAutomationId(controls[0]!);
            if (nativeId) confirmLateSubmission(scope.windowIdentity, nativeId, marker);
          }
        },
      });
      let result: ToolResult;
      try {
        check(typeof app === 'string' && validApplication(app));
        await allowed();
        directory = await mkdtemp(join(tmpdir(), 'kite-desktop-'));
        executor = await createExecutor(context.executionId);
        const value = await executor.execute({
          code,
          signal,
          call(method, args) {
            if (stopped || pending) throw Error('computer_action_stopped');
            pending = batch
              .call(method, args)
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
              content: JSON.stringify({
                output: value.output,
                value: value.value,
                actions: count,
                ...(deliveredClick
                  ? {
                      delivery: 'delivered_unverified',
                      applicationEffect: 'unverified',
                      verification: deliveredClick.verification,
                      replayAllowed: false,
                    }
                  : {}),
              }),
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
        if (directory)
          await rm(directory, {
            recursive: true,
            force: true,
            maxRetries: 3,
            retryDelay: 80,
          }).catch(() => {
            uncertain = true;
            stopped = failure('computer_cleanup_failed');
          });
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
      recording?.record();
      const final = stopped ?? result;
      const observed =
        final.outcome === 'outcome_unknown' && clickScope
          ? {
              ...clickScope,
              kind: 'click',
              delivery: 'outcome_unknown',
              applicationEffect: 'unverified',
            }
          : (deliveredClick ??
            (final.outcome === 'succeeded' &&
            !inputAttempted &&
            !mixedObservations &&
            readOnlySnapshot
              ? { ...readOnlySnapshot, kind: 'snapshot', target: app, readOnly: true }
              : undefined));
      if (observed)
        final.details = {
          ...(final.details ? record(final.details) : {}),
          computerAction: {
            ...observed,
            hostOrder: observed.kind === 'snapshot' ? started : process.hrtime.bigint().toString(),
          },
        };
      if (batch.progress())
        final.details = {
          ...(final.details ? record(final.details) : {}),
          batch: batch.progress()!,
        };
      return trace.attach(final);
    },
  };
}

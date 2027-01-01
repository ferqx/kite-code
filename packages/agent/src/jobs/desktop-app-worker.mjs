// Embedded in the GUI Job. Only the host supplies the program and validated arguments.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, join } from 'node:path';

const {
  ax,
  owner,
  rootProof,
  sourceSurface = 'window',
  proof,
  computer,
  visual,
  cli,
  action,
  app,
  bundle,
  identity,
  name,
  windowId,
  text,
  file,
  workspace,
  state,
} = JSON.parse(process.argv[1]);
const deadline = ax && action === 'waitFor' ? performance.now() + (ax.timeoutMs ?? 5000) : Infinity;
function remaining() {
  const ms = Math.floor(deadline - performance.now());
  requireState(ms > 0, 'computer_wait_timeout');
  return ms;
}
const run = (program, args) =>
  execFileSync(program, args, {
    encoding: 'utf8',
    timeout: deadline === Infinity ? 12000 : remaining(),
    killSignal: 'SIGKILL',
    maxBuffer: 2 * 1024 * 1024,
    input:
      args.includes('--stdin') || (program === '/usr/bin/osascript' && args.at(-2) === 'close')
        ? text
        : undefined,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      PATH: '/usr/bin:/bin',
      HOME: process.cwd(),
      TMPDIR: process.cwd(),
      AGENT_DESKTOP_HOME: join(process.cwd(), 'state'),
      LANG: 'en_US.UTF-8',
    },
  });
function requireState(ok, message) {
  if (!ok) throw new Error(message);
}
const nativeErrors = new Map([
  ['WINDOW_NOT_FOUND', 'window_not_found'],
  ['APP_NOT_FOUND', 'not_running'],
  ['APP_NOT_RUNNING', 'not_running'],
  ['STALE_REF', 'stale_reference'],
  ['AMBIGUOUS_TARGET', 'ambiguous_target'],
  ['PERMISSION_DENIED', 'permission_denied'],
  ['ACCESSIBILITY_DENIED', 'permission_denied'],
  ['ACCESSIBILITY_PERMISSION_DENIED', 'permission_denied'],
  ['PERMISSION_REQUIRED', 'permission_denied'],
  ['POLICY_DENIED', 'policy_denied'],
  ['TIMEOUT', 'timeout'],
  ['ACTION_TIMEOUT', 'timeout'],
  ['INVALID_ARGS', 'invalid_arguments'],
  ['ACTION_FAILED', 'action_failed'],
  ['PLATFORM_NOT_SUPPORTED', 'unsupported_operation'],
  ['UNSUPPORTED_OPERATION', 'unsupported_operation'],
  ['ELEMENT_NOT_FOUND', 'control_not_found'],
  ['NOT_SUPPORTED', 'unsupported_operation'],
]);
let failureDetails;
function call(command, ...args) {
  let output;
  try {
    output = run(cli, [command, ...args]);
  } catch (error) {
    if (error.message === 'computer_wait_timeout') throw error;
    if (error.code === 'ETIMEDOUT')
      throw Error(deadline === Infinity ? 'timeout' : 'computer_wait_timeout');
    output = error.stdout;
  }
  let result;
  try {
    result = JSON.parse(output);
  } catch {
    throw Error('invalid_receipt');
  }
  requireState(
    result?.command === command ||
      (result?.command === 'unknown' &&
        result.ok === false &&
        result.error?.code === 'INVALID_ARGS'),
    'invalid_receipt',
  );
  if (result.ok !== true) {
    const disposition = result.error?.disposition;
    const delivery = disposition?.delivery;
    const retry = disposition?.retry;
    failureDetails = {
      operation: command,
      ...(result.error?.details?.kind === 'post_action_verification'
        ? { verificationFailed: true }
        : {}),
      delivery: [
        'not_delivered',
        'delivered_verified',
        'delivered_unverified',
        'delivery_uncertain',
      ].includes(delivery)
        ? delivery
        : 'unknown',
      retry:
        !attempted && retry === 'safe' && delivery === 'not_delivered'
          ? 'safe'
          : retry === 'unsafe'
            ? 'unsafe'
            : 'unknown',
    };
    if (command === 'wait' && result.error?.code === 'TIMEOUT')
      throw Error('computer_wait_timeout');
    throw Error(nativeErrors.get(result.error?.code) ?? 'desktop_request_failed');
  }
  if (ax?.event && (command === 'list-surfaces' || command === 'list-windows')) {
    for (const part of [result, result.data])
      requireState(
        part &&
          part.complete !== false &&
          !part.truncated &&
          !part.partial &&
          part.skipped === undefined,
        'incomplete_snapshot',
      );
  }
  return result.data;
}
function checkBundle() {
  const st = statSync(bundle, { bigint: true });
  requireState(
    realpathSync(bundle) === bundle && [st.dev, st.ino, st.ctimeNs].join(':') === identity,
    'application_changed',
  );
}
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
function verifyProcess(pid) {
  const executable = run('/bin/ps', ['-p', String(pid), '-o', 'comm=']).trim();
  checkBundle();
  requireState(
    realpathSync(executable).startsWith(`${bundle}/Contents/MacOS/`),
    'application_mismatch',
  );
}
function listApps() {
  function inventory() {
    const data = call('list-apps', '--app', app);
    requireState(Array.isArray(data?.apps), 'invalid_receipt');
    const seen = new Set();
    const apps = data.apps.map(({ name, pid, process_instance, presentation }) => {
      requireState(
        typeof name === 'string' &&
          name.toLowerCase() === app.toLowerCase() &&
          Number.isSafeInteger(pid) &&
          pid > 0 &&
          pid <= 2147483647 &&
          !seen.has(pid) &&
          typeof process_instance === 'string' &&
          /^macos-proc-v1:\d{1,20}:\d{1,6}$/.test(process_instance),
        'application_mismatch',
      );
      seen.add(pid);
      return {
        name,
        pid,
        processInstance: process_instance,
        ...(['foreground', 'background'].includes(presentation) ? { presentation } : {}),
      };
    });
    return { apps, complete: data.complete !== false && data.skipped === undefined };
  }
  const first = inventory();
  if (!first.apps.length) return first;
  for (const row of first.apps) verifyProcess(row.pid);
  const next = inventory();
  requireState(
    next.apps.length === first.apps.length &&
      first.apps.every((a) =>
        next.apps.some((b) => a.pid === b.pid && a.processInstance === b.processInstance),
      ),
    'application_changed',
  );
  return { apps: next.apps, complete: first.complete && next.complete };
}
function windows() {
  const list = call('list-windows', '--app', app);
  requireState(
    Array.isArray(list) && new Set(list.map((w) => w.id)).size === list.length,
    'invalid_window',
  );
  const checked = new Set();
  for (const win of list) {
    requireState(/^w-\d+$/.test(win.id) && win.process_instance, 'invalid_window');
    if (ax?.event)
      requireState(
        !win.truncated &&
          win.complete !== false &&
          !win.partial &&
          typeof win.visible === 'boolean' &&
          typeof win.accessible === 'boolean' &&
          typeof win.is_focused === 'boolean' &&
          typeof win.process_instance === 'string' &&
          typeof win.title === 'string' &&
          win.bounds,
        'incomplete_snapshot',
      );
    if (checked.has(win.pid)) continue;
    checked.add(win.pid);
    requireState(
      Number.isSafeInteger(win.pid) &&
        win.pid > 0 &&
        /^w-\d+$/.test(win.id) &&
        win.process_instance,
      'invalid_window',
    );
    verifyProcess(win.pid);
  }
  // ScreenCaptureKit adds a non-AX sharing indicator to the app's own
  // window list. Never select it as a document or query its nonexistent AX tree.
  return list.filter((w) => {
    const b = w.bounds;
    if (
      w.accessible !== false ||
      w.visible !== true ||
      w.is_focused !== false ||
      (w.title && w.title !== 'Window' && w.title !== w.app_name && w.title !== app) ||
      b?.width !== 66 ||
      b.height !== 20
    )
      return true;
    return !list.some(
      (host) =>
        host.pid === w.pid &&
        host.process_instance === w.process_instance &&
        host.accessible === true &&
        host.visible === true &&
        host.bounds?.width >= 100 &&
        host.bounds.height >= 40 &&
        b.x >= host.bounds.x &&
        b.x <= host.bounds.x + 24 &&
        b.y >= host.bounds.y &&
        b.y <= host.bounds.y + 24,
    );
  });
}
// Window-server titles may be redacted to the application name without screen recording.
// Read only top-level AX metadata for selection, never nested document text.
function windowTitle(win, tree) {
  const labels = (tree.children ?? []).filter(
    (n) => n.role === 'statictext' && n.name && /\.txt$/i.test(n.name),
  );
  if (tree.role === 'window' && tree.name && tree.name !== win.app_name && tree.name !== app)
    return tree.name;
  if (
    labels.length === 1 &&
    tree.children.some((n) => n.role === 'image' && n.name === labels[0].name)
  )
    return labels[0].name;
  return win.title;
}
function titles(list) {
  return list.map((win) => {
    if (win.title && win.title !== win.app_name && win.title !== app) return win;
    const data = call('snapshot', '--app', app, '--window-id', win.id, '--max-depth', '1');
    requireState(data.window.id === win.id, 'window_changed');
    return { ...win, title: windowTitle(win, data.tree) };
  });
}
function candidates(list) {
  return windowCandidates(titles(list));
}
function windowCandidates(list) {
  return {
    windows: list.map(({ id, title, is_focused }) => ({ id, title, focused: is_focused })),
    advice: 'Select the intended --window-id from a fresh snapshot.',
  };
}
const windowWrite = ['moveWindow', 'resizeWindow', 'minimize'].includes(action);
function observe(list, id, rootRef) {
  const win = id ? list.find((w) => w.id === id) : list.length === 1 ? list[0] : undefined;
  requireState(win, 'select_window');
  const listedTitle = win.title;
  const projected = action === 'inspect' && (!rootProof || !!rootRef);
  const data = call(
    'snapshot',
    ...(rootRef
      ? ['--root', rootRef]
      : [
          '--app',
          app,
          '--window-id',
          win.id,
          ...(sourceSurface === 'window' ? [] : ['--surface', sourceSurface]),
        ]),
    ...(projected
      ? [
          ...(ax.skeleton ? ['--skeleton'] : []),
          ...(ax.compact !== false ? ['--compact'] : []),
          ...(ax.interactiveOnly ? ['--interactive-only'] : []),
          ...(ax.includeBounds ? ['--include-bounds'] : []),
        ]
      : ax && !windowWrite
        ? ['--include-bounds']
        : ['--compact']),
    '--max-depth',
    projected ? String(ax.maxDepth ?? 25) : '25',
  );
  requireState(data.window?.id === win.id && data.tree, 'incomplete_snapshot');
  if (ax)
    requireState(
      (win.app_name == null || data.app === win.app_name) &&
        data.window.title === listedTitle &&
        (data.window.pid == null || data.window.pid === win.pid) &&
        (data.window.process_instance == null ||
          data.window.process_instance === win.process_instance),
      'window_changed',
    );
  let incomplete =
    data.complete !== true || data.truncated === true || data.identity_unproven === true;
  if (incomplete)
    requireState(
      data.complete === false && computer && (visual || action === 'snapshot' || projected),
      'incomplete_snapshot',
    );
  win.title = windowTitle(win, data.tree);
  let protectedContent = false,
    canvas = false;
  const fields = [],
    controls = [],
    staticLines = [],
    values = [];
  const changes = [];
  const nodes = [];
  const ids = new Map();
  const nativeRefs = new Set();
  function visit(node) {
    if (ax) {
      if (
        projected &&
        (node.subtree_truncated ||
          (ax.skeleton && node.children_count > (node.children?.length ?? 0)))
      )
        incomplete = true;
      requireState(
        (projected || !node.subtree_truncated) &&
          [node.states, node.available_actions].every(
            (items) =>
              items == null || (Array.isArray(items) && items.every((s) => typeof s === 'string')),
          ),
        'incomplete_snapshot',
      );
      if (node.ref_id != null) {
        const token =
          typeof node.ref_id === 'string' &&
          /^@([a-zA-Z0-9_-]{3,64}):e([1-9]\d{0,9})$/.exec(node.ref_id);
        requireState(
          token &&
            token[1] === data.snapshot_id &&
            Number(token[2]) <= 4294967295 &&
            !nativeRefs.has(node.ref_id),
          'incomplete_snapshot',
        );
        nativeRefs.add(node.ref_id);
      }
    }
    if (
      node.states?.includes('protected') ||
      node.states?.includes('secure') ||
      node.role === 'securetextfield'
    ) {
      protectedContent = true;
      return;
    }
    if (['canvas', 'drawingarea'].includes(node.role)) canvas = true;
    if (
      ['textfield', 'textarea', 'textbox'].includes(node.role) &&
      node.ref_id &&
      node.available_actions?.includes('SetValue') &&
      !node.states?.some((s) => ['disabled', 'readonly'].includes(s))
    ) {
      fields.push({
        name: node.name || node.native_id?.value || node.role,
        ref: node.ref_id,
        value: node.value ?? '',
      });
    }
    const native = node.native_id?.value;
    // Focus, pointer, scroll offsets and snapshot refs change during passive observation.
    if (
      node.role !== 'scrollbar' &&
      !(
        node.role === 'group' &&
        !node.name &&
        !native &&
        node.value == null &&
        !node.states?.includes('selected')
      )
    )
      changes.push([
        node.role,
        node.name,
        node.value,
        native,
        node.states
          ?.filter((s) => ['disabled', 'selected', 'checked', 'expanded'].includes(s))
          .sort() ?? [],
      ]);
    // Native window close is reserved for the guarded new-document flow.
    const lifecycle = [node.subrole, node.native_role, node.native_subrole, native, node.name].some(
      (v) =>
        typeof v === 'string' &&
        /^(?:AXCloseButton|_?NSWindowCloseButton|close(?: window| document| tab)?|关闭(?:窗口|文稿|标签页)?|關閉(?:視窗|文件)?|×)$/iu.test(
          v.trim(),
        ),
    );
    if (lifecycle && node.name === name && action === 'click') throw Error('window_close_denied');
    if (ax) {
      const id = node.native_id;
      const key =
        ['ax_identifier', 'ax_dom_identifier'].includes(id?.kind) &&
        typeof id.value === 'string' &&
        id.value.trim()
          ? JSON.stringify([id.kind, id.value])
          : null;
      if (key) ids.set(key, (ids.get(key) ?? 0) + 1);
      nodes.push({ node, key, lifecycle });
    }
    if (!lifecycle && node.ref_id && node.available_actions?.includes('Click') && node.name)
      controls.push({ name: node.name, ref: node.ref_id });
    if (typeof native === 'string' && native.includes(';value:')) values.push(native);
    if (node.value != null) values.push(String(node.value));
    if (node.role === 'statictext' && node.name) {
      values.push(node.name);
      if (!node.states?.some((s) => s === 'hidden' || s === 'offscreen'))
        staticLines.push(node.name);
    }
    for (const child of node.children ?? []) visit(child);
  }
  visit(data.tree);
  const current = windows().find((w) => w.id === win.id);
  requireState(
    current?.id === win.id &&
      (!ax || current.title === listedTitle) &&
      current.pid === win.pid &&
      current.process_instance === win.process_instance,
    'window_changed',
  );
  const revision = createHash('sha256')
    .update(JSON.stringify([win.id, win.process_instance, win.title, changes]))
    .digest('hex')
    .slice(0, 12);
  const windowProof =
    computer &&
    (action === 'snapshot' || windowWrite) &&
    !incomplete &&
    !protectedContent &&
    data.tree.role === 'window' &&
    win.visible === true &&
    win.accessible === true &&
    win.minimized === false &&
    win.is_focused === false &&
    !changes.some((c) => ['dialog', 'sheet', 'alert'].includes(c[0])) &&
    current.title === listedTitle &&
    current.visible === true &&
    current.accessible === true &&
    current.minimized === false &&
    current.is_focused === false &&
    current.bounds &&
    JSON.stringify(current.bounds) === JSON.stringify(win.bounds) &&
    createHash('sha256')
      .update(
        JSON.stringify(
          [
            bundle,
            identity,
            current.pid,
            current.process_instance,
            current.id,
            listedTitle,
            current.bounds,
            revision,
            data.tree,
          ],
          (k, v) => (k === 'ref_id' ? undefined : v),
        ),
      )
      .digest('hex');
  // AX window-sharing controls and browser tab memory labels vary as capture
  // starts. Visual input also verifies a fresh pixel digest in the paired Main.
  const visualState = createHash('sha256')
    .update(
      JSON.stringify([
        win.id,
        win.process_instance,
        win.title,
        win.bounds,
        fields.map((f) => [f.name, f.value]),
        changes.filter((c) => ['dialog', 'sheet', 'securetextfield'].includes(c[0])),
      ]),
    )
    .digest('hex')
    .slice(0, 12);
  return {
    windowProof,
    listedTitle,
    ...(ax ? { nodes, ids, tree: data.tree } : {}),
    incomplete,
    visualState,
    revision,
    win,
    fields,
    controls,
    protectedContent,
    canvas,
    values: [...new Set(values)].slice(0, 80),
    staticLines,
  };
}
function summary(view) {
  return {
    ...(view.windowProof ? { windowProof: view.windowProof } : {}),
    ...(view.canvas || (!view.fields.length && !view.controls.length && !view.values.length)
      ? { visualNeeded: true }
      : {}),
    ...(computer ? { visualState: view.visualState } : {}),
    window: view.win.id,
    state: view.revision,
    title: view.win.title,
    fields: view.fields.map(({ name, value }) => ({ name, value })),
    values: view.values,
    ...(computer && action === 'snapshot' && !view.protectedContent && view.staticLines.length <= 80
      ? { batchLines: view.staticLines.filter((line) => view.values.includes(line)) }
      : {}),
    buttons: view.controls.map((c) => c.name).slice(0, 160),
  };
}
const documentGuard = `ObjC.import('Cocoa')
ObjC.import('ApplicationServices')
function attr(el,key){
  const value=Ref()
  if(!$.AXUIElementCopyAttributeValue(el,$(key),value))return ObjC.castRefToObject(value[0])
}
function run(argv){
  const app=$.AXUIElementCreateApplication(Number(argv[0]))
  const url=ObjC.unwrap($.NSURL.fileURLWithPath(argv[1]).absoluteString)
  const wins=attr(app,'AXWindows')
  // Some adapters localize the native close control and omit its AX subrole.
  if(argv[2]==='button'){
    if(!wins || !wins.count)return 'window_changed'
    for(let i=0;i<wins.count;i++){
      const close=attr(wins.objectAtIndex(i),'AXCloseButton')
      if(!close)continue
      for(const key of ['AXTitle','AXDescription','AXHelp','AXIdentifier']){
        const label=ObjC.unwrap(attr(close,key))
        if(typeof label==='string' && label.normalize()===argv[3].normalize())return 'window_close_denied'
      }
    }
    return 'ready'
  }
  const candidates=[]
  for(let i=0;i<wins.count;i++){
    const item=wins.objectAtIndex(i)
    const title=ObjC.unwrap(attr(item,'AXTitle'))
    if(typeof title==='string' && title.normalize()===argv[3].normalize())candidates.push(item)
  }
  if(candidates.length!==1)return 'document_mismatch'
  const win=candidates[0]
  if(argv[2]==='front'){
    const current=attr(app,'AXFocusedWindow')
    return ObjC.unwrap(attr(app,'AXFrontmost'))===true && current && $.CFEqual(current,win) &&
      ObjC.unwrap(attr(current,'AXTitle'))===argv[3]?'ready':'window_changed'
  }
  const document=ObjC.unwrap(attr(win,'AXDocument'))
  if(argv[2]==='plain')return document?'document_file_required':'ready'
  if(document!==url)return 'document_mismatch'
  if(argv[2]==='verify')return 'ready'
  const fields=[]
  function inspect(el,depth){
    if(depth>12)throw Error('deep_tree')
    const role=ObjC.unwrap(attr(el,'AXRole'))
    if(role==='AXSheet'||role==='AXDialog')throw Error('dialog')
    if(role==='AXTextArea'){fields.push(el);return}
    const children=attr(el,'AXChildren')
    if(children)for(let i=0;i<children.count;i++)inspect(children.objectAtIndex(i),depth+1)
  }
  inspect(win,0)
  const close=attr(win,'AXCloseButton')
  if(fields.length!==1)return 'unsupported_document'
  if(argv[2]==='edit')return ObjC.unwrap(attr(fields[0],'AXValue'))===''?'ready':'document_changed'
  if(!close||!ObjC.unwrap(attr(close,'AXEnabled')))return 'unsupported_document'
  const expected=argv[2]==='check'?'':ObjC.unwrap($.NSString.alloc.initWithDataEncoding($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile,$.NSUTF8StringEncoding))
  if(ObjC.unwrap(attr(win,'AXDocument'))!==url||ObjC.unwrap(attr(fields[0],'AXValue'))!==expected)return 'document_changed'
  if(argv[2]==='check' && ObjC.unwrap(attr(app,'AXFrontmost'))===false)return 'ready'
  if(ObjC.unwrap(attr(app,'AXFrontmost'))!==false)return 'user_active'
  if(argv[2]!=='close'||!expected)return 'document_changed'
  return $.AXUIElementPerformAction(close,$('AXPress'))===0?'requested':'unknown'
}
`;
function geometry(rect) {
  const { x, y, width, height } = rect ?? {};
  requireState(
    [x, y, width, height].every((n) => Number.isFinite(n) && Math.abs(n) <= 10000000) &&
      width > 0 &&
      height > 0,
    'invalid_geometry',
  );
  return { x, y, width, height };
}
function windowRow(w) {
  requireState(
    typeof w.title === 'string' &&
      typeof w.process_instance === 'string' &&
      [w.is_focused, w.visible, w.accessible, w.minimized].every(
        (v) => v === undefined || typeof v === 'boolean',
      ),
    'invalid_window',
  );
  return {
    id: w.id,
    title: w.title,
    focused: w.is_focused,
    visible: w.visible,
    accessible: w.accessible,
    minimized: w.minimized,
    ...(w.bounds == null ? {} : { bounds: geometry(w.bounds) }),
    owner: createHash('sha256')
      .update(JSON.stringify([bundle, identity, w.id, w.pid, w.process_instance, w.title]))
      .digest('hex'),
  };
}
function windowDisplays(win) {
  const before = windowRow(win);
  requireState(
    before.visible === true && before.accessible === true && !before.minimized && before.bounds,
    'window_unavailable',
  );
  const inventory = call('list-displays');
  const current = windows().find((w) => w.id === win.id);
  requireState(
    current && JSON.stringify(windowRow(current)) === JSON.stringify(before),
    'window_changed',
  );
  requireState(Array.isArray(inventory), 'invalid_receipt');
  const displays = [];
  // Both CGWindow bounds and CGDisplay bounds use global points. Project
  // only the overlap, never a display identifier or its off-window extent.
  const window = before.bounds;
  for (const display of inventory) {
    const screen = geometry(display?.bounds);
    const x = Math.max(window.x, screen.x),
      y = Math.max(window.y, screen.y);
    const width = Math.min(window.x + window.width, screen.x + screen.width) - x;
    const height = Math.min(window.y + window.height, screen.y + screen.height) - y;
    if (width <= 0 || height <= 0) continue;
    const scale = display.scale;
    requireState(Number.isFinite(scale) && scale > 0, 'invalid_geometry');
    displays.push({ bounds: { x, y, width, height }, scale });
  }
  requireState(displays.length > 0, 'window_unavailable');
  return { windowId: win.id, displays };
}
function mutateWindow(list, win) {
  const before = windowRow(win);
  requireState(
    before.visible === true &&
      before.accessible === true &&
      before.minimized === false &&
      before.focused === false &&
      before.bounds,
    'window_unavailable',
  );
  const move = action === 'moveWindow',
    resize = action === 'resizeWindow';
  const desired = {
    ...before.bounds,
    ...(move ? { x: ax.x, y: ax.y } : resize ? { width: ax.width, height: ax.height } : {}),
  };
  const screens = call('list-displays');
  requireState(Array.isArray(screens), 'invalid_receipt');
  const areas = screens.map((d) => geometry(d.bounds));
  const fits = (r) =>
    areas.some(
      (s) =>
        r.x >= s.x &&
        r.y >= s.y &&
        r.x + r.width <= s.x + s.width &&
        r.y + r.height <= s.y + s.height,
    );
  requireState(fits(before.bounds) && fits(desired), 'window_outside_display');
  const observed = observe(list, win.id);
  requireState(observed.windowProof === proof, 'interface_changed');
  if (ax.preview) return { ready: true, windowId: win.id };
  const command = move ? 'move-window' : resize ? 'resize-window' : 'minimize';
  const args = move
    ? [`--x=${ax.x}`, `--y=${ax.y}`]
    : resize
      ? ['--width', String(ax.width), '--height', String(ax.height)]
      : [];
  const scope = move ? 'window_position' : resize ? 'window_size' : 'window_minimized_state';
  attempted = true;
  const data = call(command, '--app', app, '--window-id', win.id, ...args);
  const target = data?.target;
  const delivery = data?.disposition?.delivery;
  failureDetails = {
    operation: command,
    delivery: ['delivered_verified', 'delivered_unverified'].includes(delivery)
      ? delivery
      : 'unknown',
    retry: 'unsafe',
  };
  requireState(
    data?.action === command &&
      target?.kind === 'window' &&
      target.id === win.id &&
      target.title === before.title &&
      target.process?.pid === win.pid &&
      target.process.instance === win.process_instance &&
      delivery === 'delivered_verified' &&
      data.details?.verification_scope === scope &&
      data.details.focus_returned === undefined &&
      (!move || (data.x === ax.x && data.y === ax.y)) &&
      (!resize || (data.width === ax.width && data.height === ax.height)) &&
      (!(move || resize) || (data.details.units === 'points' && data.details.tolerance === 2)),
    'window_unconfirmed',
  );
  const current = windows().find((w) => w.id === win.id);
  requireState(
    current &&
      windowRow(current).owner === before.owner &&
      current.is_focused === false &&
      current.minimized === (action === 'minimize') &&
      current.visible === (action !== 'minimize'),
    'window_changed',
  );
  const actual = geometry(current.bounds);
  requireState(
    Object.keys(desired).every((k) => Math.abs(actual[k] - desired[k]) <= 2) && fits(actual),
    'window_unconfirmed',
  );
  return {
    action,
    windowId: win.id,
    bounds: actual,
    minimized: current.minimized,
    delivery,
    verificationScope: scope,
  };
}
function eventWindow(list) {
  const current = list.find((w) => w.id === windowId);
  requireState(current && windowRow(current).owner === owner, 'window_changed');
  requireState(
    current.accessible === true && current.visible === true && current.minimized !== true,
    'window_unavailable',
  );
  return current;
}
function waitWindowEvent(list) {
  let initialIds, initialFocus;
  for (;;) {
    const current = eventWindow(list);
    const candidates = list.filter((w) => w.pid === current.pid);
    for (const w of candidates) {
      requireState(w.process_instance === current.process_instance, 'window_changed');
      windowRow(w);
    }
    remaining();
    if (ax.event === 'window-opened') {
      initialIds ??= new Set(candidates.map((w) => w.id));
      const opened = candidates.filter(
        (w) =>
          !initialIds.has(w.id) &&
          w.visible === true &&
          w.accessible === true &&
          w.minimized !== true,
      );
      if (opened.length) return { found: true, event: ax.event, windows: opened.map(windowRow) };
    } else {
      // AX can report every window unfocused when a focus read is unavailable.
      requireState(
        candidates.every((w) => typeof w.is_focused === 'boolean') &&
          candidates.filter((w) => w.is_focused && w.accessible === true && w.visible === true)
            .length === 1 &&
          candidates.filter((w) => w.is_focused).length === 1,
        'incomplete_snapshot',
      );
      initialFocus ??= current.is_focused;
      if (initialFocus !== current.is_focused)
        return { found: true, event: ax.event, focused: current.is_focused };
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(250, remaining()));
    list = windows();
  }
}
function sameInstance(win) {
  requireState(
    windows().some(
      (w) => w.id === win.id && w.pid === win.pid && w.process_instance === win.process_instance,
    ),
    'window_changed',
  );
}
function searchText(value) {
  return value
    .normalize('NFD')
    .replaceAll(
      /[\p{Bidi_Control}\u00ad\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/gu,
      '',
    )
    .toLowerCase()
    .trim()
    .replaceAll(/\s+/gu, ' ');
}
function waitForCount(list, win) {
  const needle = searchText(ax.text);
  requireState(needle, 'invalid_computer_wait');
  const expected = windowRow(win).owner;
  for (;;) {
    const current = list.find((w) => w.id === win.id);
    requireState(
      current && current.accessible === true && windowRow(current).owner === expected,
      'window_changed',
    );
    const view = observe(list, win.id);
    requireState(!view.incomplete, 'incomplete_snapshot');
    // visit() excludes protected nodes and their descendants. Only return a
    // count, never the unprojected descriptions, values or the search term.
    const count = view.nodes.filter(({ node }) =>
      [node.name, node.value, node.description].some(
        (v) => typeof v === 'string' && searchText(v).includes(needle),
      ),
    ).length;
    remaining();
    if (count === ax.count) return { window: win.id, found: true, complete: true, count };
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(200, remaining()));
    list = windows();
  }
}
const axCapabilities = {
  check: ['Toggle', 'Check'],
  uncheck: ['Toggle', 'Uncheck'],
  toggle: ['Toggle'],
  select: ['Select'],
  expand: ['Expand'],
  collapse: ['Collapse'],
  scroll: ['Scroll'],
  scrollTo: ['ScrollTo'],
  focus: ['SetFocus'],
  type: ['SetValue'],
};
function availableActions(node, win) {
  if (!node.name?.trim() || node.name.length > 160 || node.states?.includes('disabled')) return [];
  return Object.keys(axCapabilities).filter((method) => {
    if (!axCapabilities[method].some((c) => node.available_actions?.includes(c))) return false;
    if (method !== 'focus' && method !== 'type') return true;
    if (sourceSurface !== 'window') return false;
    if (
      win.visible !== true ||
      win.accessible !== true ||
      win.minimized !== false ||
      node.states?.some((s) => ['hidden', 'offscreen', 'secure', 'protected'].includes(s)) ||
      !node.bounds ||
      !win.bounds ||
      ![node.bounds.x, node.bounds.y, node.bounds.width, node.bounds.height].every(
        Number.isFinite,
      ) ||
      node.bounds.width <= 0 ||
      node.bounds.height <= 0 ||
      node.bounds.x >= win.bounds.x + win.bounds.width ||
      node.bounds.x + node.bounds.width <= win.bounds.x ||
      node.bounds.y >= win.bounds.y + win.bounds.height ||
      node.bounds.y + node.bounds.height <= win.bounds.y ||
      /password|passcode|verification code|密码|验证码/i.test(node.name)
    )
      return false;
    if (method === 'focus') return win.is_focused === true;
    return (
      ['textfield', 'textarea', 'textbox'].includes(node.role) &&
      node.value === '' &&
      !node.states?.includes('readonly') &&
      !/\.txt$/i.test(win.title)
    );
  });
}
// Leave room for the script return envelope and the window metadata. Never
// expose a clipped list as an exhaustive observation.
function clipRows(rows) {
  let bytes = 0;
  for (let i = 0; i < rows.length; i++) {
    bytes += Buffer.byteLength(JSON.stringify(rows[i])) + 1;
    if (bytes > 12288) {
      rows.length = i;
      return true;
    }
  }
  return false;
}
// A missing AX state can mean the property is unavailable for this role.
// Never turn that absence into an unchecked or collapsed observation.
function matchesState(node, filter) {
  const [state, flag] = filter.split('=');
  const expected = flag !== 'false';
  const states = node.states ?? [],
    actions = node.available_actions ?? [];
  const has = (s) => states.includes(s);
  if (state === 'expanded' || state === 'collapsed') {
    if (has('expanded') === has('collapsed')) return false;
    return has(state) === expected;
  }
  // Mirror the pinned macOS state_reader value vocabulary. Toggle capability
  // alone cannot distinguish an unavailable AXValue from a false one.
  const value = typeof node.value === 'string' ? node.value.trim().toLowerCase() : '';
  const mixed =
    has('indeterminate') || has('mixed') || ['2', 'mixed', 'indeterminate'].includes(value);
  const off = ['0', 'false', 'no', 'off', 'unchecked'].includes(value);
  if (state === 'checked' || state === 'indeterminate') {
    if (!['checkbox', 'switch', 'radiobutton'].includes(node.role)) return false;
    if (mixed) return state === 'indeterminate' && expected && !has('checked');
    if (has('checked') && (off || has('unchecked'))) return false;
    if (!has('checked') && !off && !has('unchecked')) return false;
    return (state === 'checked' && has('checked')) === expected;
  }
  if (state === 'selected' && mixed) return false;
  if (has(state)) return expected;
  if (expected) return false;
  if (state === 'disabled') return actions.length > 0;
  if (state === 'focused') return actions.includes('SetFocus');
  if (state === 'selected') return ['radiobutton', 'tab'].includes(node.role) && off;
  if (state === 'readonly') return actions.includes('SetValue');
  return false;
}
function matchesMetadata(node) {
  const matches = (field, query) =>
    typeof field === 'string' &&
    (ax.exact
      ? field.toLowerCase() === query.toLowerCase()
      : field.toLowerCase().includes(query.toLowerCase()));
  if (!ax.text && !ax.description && !ax.value && !ax.nativeId) return true;
  if (
    node.states?.some((s) => ['hidden', 'offscreen', 'secure', 'protected'].includes(s)) ||
    [node.name, node.description, node.native_id?.value, node.value].some(
      (v) =>
        typeof v === 'string' &&
        /password|passcode|verification code|one.time.code|credential|private.key|access.token|api.key|secret|密码|验证码|密钥|凭据/i.test(
          v,
        ),
    )
  )
    return false;
  if (
    ax.nativeId &&
    (!['ax_identifier', 'ax_dom_identifier'].includes(node.native_id?.kind) ||
      node.native_id.value !== ax.nativeId ||
      node.native_id.value.includes(';value:'))
  )
    return false;
  if (ax.description && !matches(node.description, ax.description)) return false;
  const editable =
    ['textfield', 'textarea', 'textbox', 'combobox'].includes(node.role) ||
    node.available_actions?.includes('SetValue');
  if (ax.value && (editable || !matches(node.value, ax.value))) return false;
  return (
    !ax.text ||
    [node.name, node.description, editable ? undefined : node.value].some((v) =>
      matches(v, ax.text),
    )
  );
}
function axControl(view, guard, drilled = false) {
  requireState(!view.protectedContent, 'protected_window');
  const { win, nodes, ids, tree } = view;
  if (action === 'inspect' && (!rootProof || drilled)) {
    // A filtered or clipped tree cannot establish identity or authorize input.
    // Do not issue either legacy state or element refs from this projection.
    let truncated = view.incomplete || nodes.length > 200;
    const controls = nodes.slice(0, 200).map(({ node }) => {
      const name = node.name ?? '';
      requireState(typeof name === 'string' && typeof node.role === 'string', 'invalid_receipt');
      if (name.length > 160) truncated = true;
      const control = { role: node.role, name: name.slice(0, 160), states: node.states ?? [] };
      if (ax.skeleton && Number.isSafeInteger(node.children_count) && node.children_count >= 0)
        control.childrenCount = node.children_count;
      if (ax.includeBounds && node.bounds) {
        const { x, y, width, height } = node.bounds;
        requireState([x, y, width, height].every(Number.isFinite), 'invalid_receipt');
        control.bounds = { x, y, width, height };
      }
      return control;
    });
    if (clipRows(controls)) truncated = true;
    return {
      window: win.id,
      title: win.title,
      surface: sourceSurface,
      controls,
      complete: !truncated,
      truncated,
    };
  }
  requireState(!view.incomplete, 'incomplete_snapshot');
  // Native refs are scoped to this Job. Exclude only the volatile snapshot ref,
  // binding every other observed field and the complete tree shape to the proof.
  const digest = createHash('sha256')
    .update(
      JSON.stringify(
        [
          bundle,
          identity,
          win.pid,
          win.process_instance,
          win.id,
          win.title,
          win.bounds,
          win.visible,
          win.accessible,
          win.minimized,
          win.is_focused,
          sourceSurface,
          tree,
        ],
        (key, v) => (key === 'ref_id' ? undefined : v),
      ),
    )
    .digest('hex');
  const matches = [];
  let totalMatches = 0;
  let target;
  const tokenFor = ({ node, key, lifecycle }) =>
    !lifecycle &&
    key &&
    ids.get(key) === 1 &&
    node.ref_id &&
    createHash('sha256')
      .update(JSON.stringify([digest, key]))
      .digest('hex');
  let candidates = nodes;
  if (rootProof) {
    const root = nodes.find((entry) => tokenFor(entry) === rootProof)?.node;
    requireState(root, 'interface_changed');
    if (action === 'inspect') {
      const current = windows().find((w) => w.id === win.id);
      requireState(
        current &&
          current.pid === win.pid &&
          current.process_instance === win.process_instance &&
          current.title === view.listedTitle,
        'window_changed',
      );
      const subtree = observe([current], current.id, root.ref_id);
      requireState(
        subtree.tree.role === root.role &&
          subtree.tree.name === root.name &&
          subtree.tree.native_id?.kind === root.native_id.kind &&
          subtree.tree.native_id?.value === root.native_id.value,
        'interface_changed',
      );
      return axControl(subtree, guard, true);
    }
    const children = new Set(root.children ?? []);
    for (const child of children) for (const next of child.children ?? []) children.add(next);
    candidates = nodes.filter((entry) => children.has(entry.node));
  }
  for (const entry of candidates) {
    const { node } = entry;
    const label = node.name ?? '';
    requireState(typeof label === 'string' && typeof node.role === 'string', 'invalid_receipt');
    const token = tokenFor(entry);
    if (action !== 'find') {
      if (token && token === proof) target = node;
      continue;
    }
    if (ax.role && node.role !== ax.role) continue;
    if (!matchesMetadata(node)) continue;
    if (
      ax.name &&
      (ax.exact ? label !== ax.name : !label.toLowerCase().includes(ax.name.toLowerCase()))
    )
      continue;
    if (ax.states?.some((s) => !matchesState(node, s))) continue;
    const actions = token ? availableActions(node, win) : [];
    if (
      ax.actions?.some((a) =>
        a === 'click'
          ? !token ||
            !node.available_actions?.includes('Click') ||
            node.states?.includes('disabled') ||
            !label
          : a === 'setValue'
            ? !token ||
              !node.available_actions?.includes('SetValue') ||
              !['textfield', 'textarea', 'textbox'].includes(node.role) ||
              node.states?.some((s) => ['readonly', 'disabled'].includes(s)) ||
              !!node.value
            : !actions.includes(a),
      )
    )
      continue;
    const index = totalMatches++;
    if (ax.count || (ax.first && index !== 0) || (ax.nth !== undefined && ax.nth !== index))
      continue;
    if (ax.last) matches.length = 0;
    if (matches.length < (ax.limit ?? 100))
      matches.push({
        role: node.role,
        name: label.slice(0, 160),
        ...(label.length > 160 ? { nameTruncated: true } : {}),
        actions,
        states: node.states ?? [],
        ...(token ? { proof: token } : {}),
      });
  }
  if (action === 'find') {
    const clipped = clipRows(matches);
    const selected = ax.count || ax.first || ax.last || ax.nth !== undefined;
    const truncated = clipped || (!selected && totalMatches > matches.length);
    for (const row of matches) {
      if (truncated || row.nameTruncated) {
        delete row.proof;
        row.actions = [];
      }
    }
    return { matches, totalMatches, truncated };
  }
  requireState(target, 'interface_changed');
  const ref = target.ref_id;
  if (action === 'get' || action === 'is') {
    const data = call(action, ref, '--property', ax.property);
    sameInstance(win);
    requireState(data?.ref === ref && data.property === ax.property, 'invalid_receipt');
    if (action === 'is') {
      requireState(
        typeof data.applicable === 'boolean' && typeof data.result === 'boolean',
        'invalid_receipt',
      );
      return { property: ax.property, applicable: data.applicable, result: data.result };
    }
    const v = data.value;
    if (ax.property === 'bounds' && v !== null) {
      const { x, y, width, height } = v;
      requireState([x, y, width, height].every(Number.isFinite), 'invalid_receipt');
      return { property: ax.property, value: { x, y, width, height } };
    }
    requireState(
      ax.property === 'states'
        ? Array.isArray(v) && v.every((s) => typeof s === 'string')
        : v === null || typeof v === 'string',
      'invalid_receipt',
    );
    return { property: ax.property, value: v };
  }
  if (action === 'waitFor') {
    if (ax.predicate === 'value') {
      for (;;) {
        const value = call('get', ref, '--property', 'value', '--timeout-ms', String(remaining()));
        requireState(
          value?.ref === ref &&
            value.property === 'value' &&
            (value.value === null || typeof value.value === 'string'),
          'invalid_receipt',
        );
        sameInstance(win);
        remaining();
        if (
          typeof value.value === 'string' &&
          createHash('sha256').update(value.value).digest('hex') === ax.expected
        )
          return { found: true, predicate: 'value' };
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(200, remaining()));
      }
    }
    if (ax.action === 'type') {
      requireState(
        availableActions(target, win).includes('type') &&
          !nodes.some(
            ({ node }) =>
              ['sheet', 'alert', 'dialog'].includes(node.role) || node.states?.includes('modal'),
          ),
        'action_unavailable',
      );
      guard(win, '/', 'plain');
    }
    if (ax.action)
      requireState(
        target.available_actions?.includes(ax.action === 'click' ? 'Click' : 'SetValue'),
        'action_unavailable',
      );
    const data = call(
      'wait',
      '--element',
      ref,
      '--predicate',
      ax.predicate,
      ...(ax.action ? ['--action', ax.action === 'click' ? 'click' : 'set-value'] : []),
      '--timeout',
      String(remaining()),
    );
    sameInstance(win);
    remaining();
    requireState(
      data?.found === true &&
        data.ref === ref &&
        data.predicate === ax.predicate &&
        data.observed?.[ax.predicate] === true,
      'invalid_receipt',
    );
    return { found: true, predicate: ax.predicate, action: ax.action };
  }
  requireState(availableActions(target, win).includes(action), 'action_unavailable');
  guard(win, '/', 'button', target.name);
  if (action === 'focus' || action === 'type') {
    requireState(
      !nodes.some(
        ({ node }) =>
          ['sheet', 'alert', 'dialog'].includes(node.role) || node.states?.includes('modal'),
      ),
      'dialog_pending',
    );
    const verifyWindow = () => {
      const current = windows().find((w) => w.id === win.id);
      requireState(
        current &&
          current.pid === win.pid &&
          current.process_instance === win.process_instance &&
          current.title === view.listedTitle &&
          current.is_focused === win.is_focused &&
          current.visible === true &&
          current.minimized === false &&
          current.accessible === true &&
          JSON.stringify(current.bounds) === JSON.stringify(win.bounds),
        'window_changed',
      );
      guard(win, '/', action === 'focus' ? 'front' : 'plain');
    };
    const is = (property) => {
      const status = call('is', ref, '--property', property);
      requireState(
        status?.ref === ref &&
          status.property === property &&
          status.applicable === true &&
          status.result === true,
        'action_unavailable',
      );
    };
    const value = (expected) => {
      const data = call('get', ref, '--property', 'value');
      requireState(
        data?.ref === ref && data.property === 'value' && data.value === expected,
        'field_value_changed',
      );
    };
    is('visible');
    is('enabled');
    verifyWindow();
    // Native "type" can synthesize background key events even without --headed.
    // Only an explicitly empty plain field admits equivalent AX value insertion.
    if (action === 'type') value('');
    const command = action === 'focus' ? 'focus' : 'set-value';
    attempted = true;
    const data = call(command, ref, ...(action === 'type' ? ['--stdin'] : []));
    const delivery = data?.disposition?.delivery;
    requireState(
      data?.action === command && ['delivered_verified', 'delivered_unverified'].includes(delivery),
      'invalid_receipt',
    );
    try {
      requireState(
        delivery === 'delivered_verified' && data.details?.focus_returned === undefined,
        'delivery_unconfirmed',
      );
      if (action === 'focus') is('focused');
      else value(text);
      verifyWindow();
    } catch (error) {
      failureDetails = { operation: command, delivery, retry: 'unsafe', verificationFailed: true };
      throw error;
    }
    return {
      action,
      delivery,
      alreadyInState: false,
      verificationScope: action === 'focus' ? 'element_focus' : 'element_value',
      ...(action === 'type' ? { mechanism: 'set-value', applicationCommit: 'not_verified' } : {}),
    };
  }
  const command = action === 'scrollTo' ? 'scroll-to' : action;
  const args =
    action === 'select'
      ? [ax.value]
      : action === 'scroll'
        ? ['--direction', ax.direction, '--amount', String(ax.amount ?? 3)]
        : [];
  attempted = true;
  const data = call(command, ref, ...args);
  const delivery = data?.disposition?.delivery;
  const already =
    delivery === 'not_delivered' &&
    data.steps?.some(
      (s) => s.label === 'AlreadyInState' && s.outcome === 'skipped' && s.verified === true,
    );
  requireState(
    data?.action === command &&
      (already || ['delivered_verified', 'delivered_unverified'].includes(delivery)),
    'invalid_receipt',
  );
  attempted = !already;
  const scope = data.details?.verification_scope;
  const receipt = {
    action,
    delivery,
    alreadyInState: !!already,
    ...(['element_state', 'element_value', 'unavailable'].includes(scope)
      ? { verificationScope: scope }
      : {}),
  };
  try {
    sameInstance(win);
  } catch (error) {
    failureDetails = { ...receipt, operation: command, retry: 'unsafe' };
    throw error;
  }
  return receipt;
}
let attempted = false;
function main() {
  checkBundle();
  if (action === 'version' || action === 'permissions') {
    const data = call('status');
    if (action === 'version') {
      requireState(data.version === '1.4.1', 'invalid_receipt');
      return { version: data.version };
    }
    const accessibility = data.permissions?.accessibility?.state;
    const screenRecording = data.permissions?.screen_recording?.state;
    const states = ['granted', 'denied', 'not_required', 'unknown'];
    requireState(
      states.includes(accessibility) && states.includes(screenRecording),
      'invalid_receipt',
    );
    return { accessibility, screenRecording };
  }
  if (action === 'status') {
    const data = call('status');
    return { accessibility: data.permissions.accessibility.state, session: data.session.state };
  }
  // The launchd-owned job can have a different Accessibility grant from the
  // paired Service. Check here before even opening an application or document.
  const access = call('status');
  requireState(access?.permissions?.accessibility?.state === 'granted', 'computer_access_required');
  if (action === 'listApps') return listApps();
  if (action === 'launch') {
    attempted = true;
    run('/usr/bin/open', ['-g', bundle]);
    return { requested: app };
  }
  function documentPath() {
    const path = join(workspace, file);
    const stat = statSync(path);
    requireState(
      realpathSync(path) === path && stat.isFile() && stat.nlink === 1,
      'invalid_document',
    );
    return { path, stat };
  }
  function checkDocument(win, list) {
    const { path, stat } = documentPath();
    const title = basename(path).normalize();
    requireState(
      win.title?.normalize() === title &&
        list.filter((w) => w.title?.normalize() === title).length === 1,
      'expected_unique_document_title',
    );
    return { path, stat };
  }
  function guard(target, path, phase, label = name) {
    checkBundle();
    const result = run('/usr/bin/osascript', [
      '-l',
      'JavaScript',
      '-e',
      documentGuard,
      String(target.pid),
      path,
      phase,
      phase === 'button' ? label : target.title,
    ]).trim();
    requireState(result === (phase === 'close' ? 'requested' : 'ready'), result);
  }
  // Compare exactly the editor bytes without returning unrelated file data.
  function verifySaved(expected) {
    const bytes = Buffer.from(expected, 'utf8');
    requireState(bytes.length > 0 && bytes.length <= 32768, 'native_save_unconfirmed');
    for (let i = 0; i < 20; i++) {
      const { path, stat } = documentPath();
      if (stat.size === 0) {
        pause();
        continue;
      }
      requireState(stat.size === bytes.length, 'saved_content_mismatch');
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const matches = (current) =>
          current.isFile() &&
          current.nlink === 1 &&
          current.dev === stat.dev &&
          current.ino === stat.ino &&
          current.ctimeMs === stat.ctimeMs &&
          current.size === bytes.length;
        requireState(matches(fstatSync(fd)), 'file_identity_changed');
        const actual = Buffer.alloc(bytes.length);
        requireState(
          readSync(fd, actual, 0, bytes.length, 0) === bytes.length && actual.equals(bytes),
          'saved_content_mismatch',
        );
        requireState(
          matches(fstatSync(fd)) && matches(documentPath().stat),
          'file_identity_changed',
        );
        return { bytes: bytes.length, diskVerified: true };
      } finally {
        closeSync(fd);
      }
    }
    throw Error('native_save_unconfirmed');
  }
  // LaunchServices may replace a transient window before AX can describe it.
  // Issue open exactly once. Only repeat the read, never a delivered effect.
  function openDocumentWindow(path, prior = []) {
    const title = basename(path).normalize();
    attempted = true;
    run('/usr/bin/open', ['-g', '-a', bundle, path]);
    for (let i = 0; i < 12; i++) {
      pause();
      const visible = windows().filter((win) => !prior.some((old) => old.id === win.id));
      let list;
      try {
        list = titles(visible);
      } catch (error) {
        if (error.message !== 'window_not_found' || failureDetails?.operation !== 'snapshot')
          throw error;
        failureDetails = undefined;
        continue;
      }
      const matching = list.filter((win) => win.title?.normalize() === title);
      requireState(matching.length <= 1, 'ambiguous_document');
      if (matching.length) return { target: matching[0], list };
    }
    throw Error('new_window_unconfirmed');
  }
  // This job alone owns the transition from an empty file to a fresh background window.
  function createDocument(path, stat) {
    const prior = windows();
    const title = basename(path).normalize();
    requireState(!prior.some((w) => w.is_focused), 'user_active');
    requireState(
      !titles(prior).some((w) => w.title?.normalize() === title),
      'document_already_open',
    );
    // LaunchServices records a last-use timestamp on first open. Require evidence
    // of that exact transition before starting the editing phase. Never refresh
    // the editing baseline on subsequent metadata or content changes.
    function metadata() {
      const keys = run('/usr/bin/xattr', ['-s', path]).split('\n').filter(Boolean).sort();
      requireState(
        keys.length <= 32 &&
          keys.every((key) => /^[A-Za-z0-9._#-]+$/.test(key) && !key.startsWith('-')),
        'unsupported_metadata',
      );
      const entries = keys.map((key) => [
        key,
        run('/usr/bin/xattr', ['-spx', key, path]).replace(/\s+/g, ''),
      ]);
      return new Map(entries);
    }
    const lastUse = 'com.apple.lastuseddate#PS';
    const original = metadata();
    const started = Date.now();
    let baseline = stat;
    function sameFile(current) {
      return ['dev', 'ino', 'birthtimeMs', 'mtimeMs', 'uid', 'gid', 'mode', 'nlink', 'size'].every(
        (key) => current[key] === stat[key],
      );
    }
    function unchanged() {
      const current = documentPath().stat;
      requireState(sameFile(current), 'file_identity_changed');
      requireState(current.ctimeMs === baseline.ctimeMs, 'file_metadata_changed');
    }
    function beginEditing() {
      const opened = documentPath().stat;
      requireState(sameFile(opened), 'file_identity_changed');
      if (opened.ctimeMs !== stat.ctimeMs) {
        const updated = metadata();
        const stamp = updated.get(lastUse);
        requireState(
          !original.has(lastUse) &&
            updated.size === original.size + 1 &&
            [...original].every(([key, value]) => updated.get(key) === value) &&
            /^[0-9a-fA-F]{32}$/.test(stamp ?? ''),
          'file_metadata_changed',
        );
        const millis = Number(Buffer.from(stamp, 'hex').readBigInt64LE()) * 1000;
        requireState(
          millis >= started - 1000 &&
            millis <= Date.now() &&
            Math.abs(opened.ctimeMs - millis) < 2000,
          'file_metadata_changed',
        );
        baseline = opened;
      }
      unchanged();
    }
    unchanged();
    const { target } = openDocumentWindow(path, prior);
    function view() {
      const list = titles(windows());
      requireState(!list.some((w) => w.is_focused), 'user_active');
      const current = observe(list, target.id);
      requireState(
        current.win.pid === target.pid && current.win.process_instance === target.process_instance,
        'window_changed',
      );
      checkDocument(current.win, list);
      requireState(current.fields.length === 1, 'ambiguous_field');
      return current;
    }
    beginEditing();
    const field = view().fields[0];
    requireState(
      field.value === '' && /^@[a-zA-Z0-9_-]+:e[0-9]+$/.test(field.ref),
      'invalid_empty_field',
    );
    guard(target, path, 'check');
    unchanged();
    const delivery = call('set-value', field.ref, '--stdin').disposition?.delivery;
    requireState(delivery === 'delivered_verified', 'input_unconfirmed');
    const after = view();
    requireState(after.fields[0].value === text, 'editor_content_changed');
    if (documentPath().stat.size === 0) {
      unchanged();
      guard(target, path, 'close');
    }
    return { file, window: target.id, delivery, editorValue: text, ...verifySaved(text) };
  }
  if (action === 'open' || action === 'save') {
    const { path, stat } = documentPath();
    if (action === 'open') {
      requireState(stat.size === 0, 'expected_empty_document');
      if (text) return createDocument(path, stat);
      return windowCandidates(openDocumentWindow(path).list);
    }
    const list = titles(windows());
    const selected = observe(list, windowId);
    requireState(
      state && state === selected.revision,
      state ? 'interface_changed' : 'snapshot_required',
    );
    const { win } = selected;
    checkDocument(win, list);
    requireState(selected.fields.length === 1 && selected.fields[0].value, 'ambiguous_field');
    guard(win, path, 'verify');
    const expected = selected.fields[0].value;
    if (stat.size > 0) return { file, ...verifySaved(expected) };
    // Match the focused AX document URL immediately before pressing its standard Save menu item.
    // Only data arguments cross the interpreter boundary. No keyboard events or Apple Events.
    const save = `
      ObjC.import('Cocoa')
      ObjC.import('ApplicationServices')
      function attr(el,key){
        const value=Ref()
        if(!$.AXUIElementCopyAttributeValue(el,$(key),value))return ObjC.castRefToObject(value[0])
      }
      function run(argv){
        const app=$.AXUIElementCreateApplication(Number(argv[0]))
        const matches=[]
        function visit(node,depth){
          if(depth===3){
            if(ObjC.unwrap(attr(node,'AXMenuItemCmdChar'))==='S' &&
              ObjC.unwrap(attr(node,'AXMenuItemCmdModifiers'))===0 &&
              ObjC.unwrap(attr(node,'AXEnabled')))matches.push(node)
            return
          }
          const children=attr(node,'AXChildren')
          if(children)for(let i=0;i<children.count;i++)visit(children.objectAtIndex(i),depth+1)
        }
        visit(attr(app,'AXMenuBar'),0)
        const win=attr(app,'AXFocusedWindow')
        if(
          ObjC.unwrap(attr(win,'AXDocument'))!==ObjC.unwrap($.NSURL.fileURLWithPath(argv[1]).absoluteString))throw Error('document_mismatch')
        if(matches.length!==1)return 'save_unavailable'
        if($.AXUIElementPerformAction(matches[0],$('AXPress'))!==0)throw Error('save_unavailable')
        return 'requested'
      }`;
    attempted = win.is_focused;
    const result = win.is_focused
      ? run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', save, String(win.pid), path]).trim()
      : 'save_unavailable';
    if (result === 'save_unavailable') {
      attempted = false;
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline && documentPath().stat.size === 0) pause();
      if (documentPath().stat.size === 0) throw Error('save_menu_unavailable');
    }
    requireState(result === 'requested' || result === 'save_unavailable', 'save_failed');
    return { file, ...verifySaved(expected) };
  }
  let list = windows();
  if (ax) {
    if (action === 'listWindows') return { windows: list.map(windowRow) };
    if (ax.event === 'window-opened' || ax.event === 'focus-changed') return waitWindowEvent(list);
    if (ax.event === 'window-closed') {
      for (;;) {
        remaining();
        const current = list.find((w) => w.id === windowId);
        if (!current) return { found: true, event: ax.event };
        requireState(windowRow(current).owner === owner, 'window_changed');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(250, remaining()));
        list = windows();
      }
    }
    if (ax.window) {
      for (;;) {
        remaining();
        const matches = list.filter((w) => w.title === ax.window);
        requireState(matches.length < 2, 'select_window');
        if (matches.length === 1) return { found: true, window: windowRow(matches[0]) };
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(250, remaining()));
        list = windows();
      }
    }
    const win = list.find((w) => w.id === windowId);
    requireState(win, 'select_window');
    requireState(!owner || windowRow(win).owner === owner, 'window_changed');
    if (windowWrite) return mutateWindow(list, win);
    if (action === 'waitFor' && ax.count !== undefined) return waitForCount(list, win);
    if (action === 'listDisplays') return windowDisplays(win);
    if (action === 'listSurfaces' || ax.menu || ax.surface) {
      let previousPresence;
      for (;;) {
        const before = ax.event ? eventWindow(list) : undefined;
        const data = call('list-surfaces', '--window-id', win.id);
        if (ax.event) {
          list = windows();
          const after = eventWindow(list);
          if (ax.surface === 'menu')
            requireState(before.is_focused === true && after.is_focused === true, 'window_changed');
        } else sameInstance(win);
        requireState(data?.pid === win.pid && Array.isArray(data.surfaces), 'invalid_receipt');
        const surfaces = data.surfaces.map(({ id, type, title, unclassified }) => {
          requireState(
            typeof id === 'string' &&
              typeof type === 'string' &&
              (title == null || typeof title === 'string') &&
              (unclassified == null ||
                (Array.isArray(unclassified) && unclassified.every((v) => typeof v === 'string'))),
            'invalid_receipt',
          );
          return { id, type, title, unclassified };
        });
        if (action === 'listSurfaces') return { surfaces };
        remaining();
        const kind = ax.surface ?? 'menu';
        // Menus belong to the verified application. Sheet, popover and
        // alert IDs must name this window or one of its numbered children.
        const matches = surfaces.filter(
          (s) =>
            s.type === kind &&
            (kind === 'menu' ||
              s.id === win.id ||
              s.id === `${win.id}/${kind}` ||
              (s.id.startsWith(`${win.id}/${kind}/`) &&
                /^\d+$/.test(s.id.split('/')[2]) &&
                s.id.split('/').length === 3)),
        );
        if (ax.event) {
          // Ordinary macOS windows have no row in list-surfaces. Reject
          // process-level candidates without a provable window association.
          requireState(
            surfaces.every((s) => s.id && s.type && !s.unclassified?.includes(kind)) &&
              new Set(surfaces.map((s) => s.id)).size === surfaces.length &&
              surfaces.filter((s) => s.type === kind).length === matches.length &&
              data.surfaces.every((s) => !s.truncated && !s.partial && s.complete !== false),
            'incomplete_snapshot',
          );
          const present = matches.length > 0;
          if (
            previousPresence !== undefined &&
            previousPresence !== present &&
            present === (ax.event === 'surface-appeared')
          )
            return { found: true, event: ax.event, surface: kind, surfaces: matches };
          previousPresence = present;
        } else if (ax.menu === 'closed') {
          requireState(
            !surfaces.some((s) => s.unclassified?.includes('menu')),
            'incomplete_snapshot',
          );
          if (!matches.length) return { found: true, menu: 'closed' };
        } else if (matches.length) return { found: true, surfaces: matches };
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(250, remaining()));
      }
    }
    requireState(win.accessible !== false, 'window_unavailable');
    return axControl(observe(list, windowId), guard);
  }
  for (let i = 0; !list.length && i < 5; i++) {
    pause();
    list = windows();
  }
  if (
    action === 'snapshot' &&
    (windowId ? !list.some((w) => w.id === windowId) : list.length !== 1)
  )
    return candidates(list);
  if (action === 'set-value') list = titles(list);
  const selected = windowId
    ? list.find((w) => w.id === windowId)
    : list.length === 1
      ? list[0]
      : undefined;
  if (
    selected &&
    (visual || action === 'snapshot') &&
    selected.accessible === false &&
    selected.visible === true
  ) {
    const opaque = createHash('sha256')
      .update(JSON.stringify([selected.id, selected.process_instance, selected.title]))
      .digest('hex')
      .slice(0, 12);
    if (!visual) return { window: selected.id, state: opaque, visualNeeded: true };
    requireState(state === opaque, 'interface_changed');
    return {
      window: selected.id,
      state,
      pid: selected.pid,
      bundle,
      instance: selected.process_instance,
    };
  }
  const before = observe(list, windowId);
  if (visual) {
    requireState(!before.protectedContent, 'protected_window');
    requireState(before.visualState === state, 'interface_changed');
    requireState(before.win.visible === true, 'window_changed');
    return {
      window: before.win.id,
      state,
      pid: before.win.pid,
      bundle,
      instance: before.win.process_instance,
    };
  }
  if (action !== 'snapshot')
    requireState(
      state && state === before.revision,
      state ? 'interface_changed' : 'snapshot_required',
    );
  if (action === 'snapshot' && before.incomplete) {
    requireState(!before.protectedContent, 'protected_window');
    // Never offer a partial AX list as proof of uniqueness. For an unscoped
    // read, identify the window first instead of exporting an unrelated dialog.
    return {
      window: before.win.id,
      state: before.revision,
      visualState: before.visualState,
      incomplete: true,
      visualNeeded: !!windowId,
      advice:
        'Incomplete AX tree. Select this window by ID and specify the intended target to inspect it visually.',
    };
  }
  if (action === 'snapshot') return summary(before);
  const editing = action === 'set-value';
  requireState(editing || action === 'click', 'invalid_action');
  const matches = (editing ? before.fields : before.controls).filter((c) => c.name === name);
  if (computer && !editing && matches.length === 0 && !before.protectedContent)
    return { ...summary(before), visualNeeded: true, notClicked: true };
  requireState(matches.length === 1, 'expected_one_matching_control');
  if (editing) {
    requireState(matches[0].value === '', 'field_not_empty');
    if (file || /\.txt$/i.test(before.win.title)) {
      requireState(file, 'document_file_required');
      const { path, stat } = checkDocument(before.win, list);
      requireState(stat.size === 0, 'expected_empty_document');
      guard(before.win, path, 'edit');
      const current = documentPath().stat;
      requireState(
        current.dev === stat.dev &&
          current.ino === stat.ino &&
          current.ctimeMs === stat.ctimeMs &&
          current.size === 0,
        'file_identity_changed',
      );
    } else guard(before.win, '/', 'plain');
  }
  if (!editing) guard(before.win, '/', 'button');
  const ref = matches[0].ref;
  requireState(/^@[a-zA-Z0-9_-]+:e[0-9]+$/.test(ref), 'invalid_reference');
  attempted = true;
  const result = editing ? call('set-value', ref, '--stdin') : call('click', ref);
  const next = windows();
  const receipt = { action, name, delivery: result.disposition?.delivery };
  if (
    !next.some(
      (w) => w.id === before.win.id && w.process_instance === before.win.process_instance,
    ) ||
    next.some((w) => !list.some((old) => old.id === w.id))
  )
    return { ...receipt, ...candidates(next) };
  let after = observe(next, before.win.id);
  if (editing && file) {
    // TextEdit publishes its edited title controls after the AX value changes.
    // Return the settled revision without weakening the next save's state check.
    const deadline = Date.now() + 2500;
    const initial = after.revision;
    for (;;) {
      requireState(after.win.process_instance === before.win.process_instance, 'window_changed');
      requireState(
        after.fields.length === 1 && after.fields[0].value === text,
        'editor_content_changed',
      );
      if (!after.win.is_focused || after.revision !== initial || Date.now() >= deadline) break;
      pause();
      const current = windows();
      requireState(!current.some((w) => !list.some((old) => old.id === w.id)), 'window_changed');
      after = observe(current, before.win.id);
    }
    guard(after.win, documentPath().path, 'verify');
  }
  return { ...receipt, ...summary(after) };
}
try {
  console.log(JSON.stringify(main()));
} catch (error) {
  const reason = /^[a-z_]+$/.test(error.message) ? error.message : 'desktop_operation_failed';
  console.log(
    JSON.stringify({
      reason,
      attempted,
      ...failureDetails,
      advice:
        reason === 'save_menu_unavailable'
          ? 'Save was not dispatched and the document is still empty on disk. Leave the editor open. Ask the user to save the existing document. Do not retype, close or overwrite it.'
          : reason === 'computer_access_required'
            ? 'No action taken. Allow Accessibility for the desktop runtime in macOS System Settings.'
            : reason === 'snapshot_required'
              ? 'No action taken. Read a fresh snapshot and include its --state.'
              : reason === 'interface_changed'
                ? 'No action taken. Reobserve and compare the target and values. Continue only if the intended state is intact. Preserve any user changes.'
                : reason === 'user_active' ||
                    reason === 'saved_content_mismatch' ||
                    reason === 'file_metadata_changed' ||
                    reason === 'file_identity_changed' ||
                    reason === 'editor_content_changed' ||
                    reason === 'document_changed' ||
                    reason === 'document_mismatch'
                  ? 'Stop. User interaction or document conflict. Do not retry, close or overwrite.'
                  : attempted
                    ? 'Effect unknown. Inspect before continuing. Do not repeat.'
                    : 'No action taken. Check the app and control name.',
    }),
  );
  process.exitCode = 1;
}

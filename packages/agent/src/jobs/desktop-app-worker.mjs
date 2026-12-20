// Embedded in the GUI Job. Only the host supplies the program and validated arguments.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  realpathSync,
  statSync,
  openSync,
  closeSync,
  fstatSync,
  readSync,
  constants,
} from 'node:fs';
import { basename, join } from 'node:path';

const {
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
const run = (program, args) =>
  execFileSync(program, args, {
    encoding: 'utf8',
    timeout: 12000,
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
    if (error.code === 'ETIMEDOUT') throw Error('timeout');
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
      delivery: ['not_delivered', 'delivered_verified', 'delivered_unverified'].includes(delivery)
        ? delivery
        : 'unknown',
      retry:
        !attempted && retry === 'safe' && delivery === 'not_delivered'
          ? 'safe'
          : retry === 'unsafe'
            ? 'unsafe'
            : 'unknown',
    };
    throw Error(nativeErrors.get(result.error?.code) ?? 'desktop_request_failed');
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
function windows() {
  const list = call('list-windows', '--app', app);
  const checked = new Set();
  for (const win of list) {
    requireState(/^w-\d+$/.test(win.id) && win.process_instance, 'invalid_window');
    if (checked.has(win.pid)) continue;
    checked.add(win.pid);
    requireState(
      Number.isSafeInteger(win.pid) &&
        win.pid > 0 &&
        /^w-\d+$/.test(win.id) &&
        win.process_instance,
      'invalid_window',
    );
    const executable = run('/bin/ps', ['-p', String(win.pid), '-o', 'comm=']).trim();
    checkBundle();
    requireState(
      realpathSync(executable).startsWith(`${bundle}/Contents/MacOS/`),
      'application_mismatch',
    );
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
function observe(list, id) {
  const win = id ? list.find((w) => w.id === id) : list.length === 1 ? list[0] : undefined;
  requireState(win, 'select_window');
  const data = call(
    'snapshot',
    '--app',
    app,
    '--window-id',
    win.id,
    '--compact',
    '--max-depth',
    '25',
  );
  requireState(data.window?.id === win.id && data.tree, 'incomplete_snapshot');
  const incomplete = data.complete !== true;
  if (incomplete)
    requireState(
      data.complete === false && computer && (visual || action === 'snapshot'),
      'incomplete_snapshot',
    );
  win.title = windowTitle(win, data.tree);
  let protectedContent = false,
    canvas = false;
  const fields = [],
    controls = [],
    values = [];
  const changes = [];
  function visit(node) {
    if (node.states?.includes('protected') || node.role === 'securetextfield') {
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
    if (!lifecycle && node.ref_id && node.available_actions?.includes('Click') && node.name)
      controls.push({ name: node.name, ref: node.ref_id });
    if (typeof native === 'string' && native.includes(';value:')) values.push(native);
    if (node.value != null) values.push(String(node.value));
    if (node.role === 'statictext' && node.name) values.push(node.name);
    for (const child of node.children ?? []) visit(child);
  }
  visit(data.tree);
  const current = windows().find((w) => w.id === win.id);
  requireState(
    current?.id === win.id && current.process_instance === win.process_instance,
    'window_changed',
  );
  const revision = createHash('sha256')
    .update(JSON.stringify([win.id, win.process_instance, win.title, changes]))
    .digest('hex')
    .slice(0, 12);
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
    incomplete,
    visualState,
    revision,
    win,
    fields,
    controls,
    protectedContent,
    canvas,
    values: [...new Set(values)].slice(0, 80),
  };
}
function summary(view) {
  return {
    ...(view.canvas || (!view.fields.length && !view.controls.length && !view.values.length)
      ? { visualNeeded: true }
      : {}),
    ...(computer ? { visualState: view.visualState } : {}),
    window: view.win.id,
    state: view.revision,
    title: view.win.title,
    fields: view.fields.map(({ name, value }) => ({ name, value })),
    values: view.values,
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
let attempted = false;
function main() {
  checkBundle();
  if (action === 'status') {
    const data = call('status');
    return { accessibility: data.permissions.accessibility.state, session: data.session.state };
  }
  // The launchd-owned job can have a different Accessibility grant from the
  // paired Service. Check here before even opening an application or document.
  const access = call('status');
  requireState(access?.permissions?.accessibility?.state === 'granted', 'computer_access_required');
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
  function guard(target, path, phase) {
    checkBundle();
    const result = run('/usr/bin/osascript', [
      '-l',
      'JavaScript',
      '-e',
      documentGuard,
      String(target.pid),
      path,
      phase,
      phase === 'button' ? name : target.title,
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

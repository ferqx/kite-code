// Run explicitly on an idle, unlocked Windows x64 desktop. --placement uses a
// visible nonactivating test window. --restore creates a translucent, click-through
// maximized test window. The ordinary controls run stays offscreen.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ToolContext } from '@kite-ai/agent/extensions';
import { launchIdentity } from '../../../../packages/agent/src/jobs/launch-identity';
import {
  createWindowsComputerTool,
  windowsComputerCapability,
} from '../../../../packages/agent/src/tools/windows-computer';
import { buildTraceEngineAssets } from '../../src/trace-extensions/engine/build-assets';
import { windowsComputerExecutor } from '../../src/windows-computer-executor';

const formSource = String.raw`
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

sealed class Fixture : Form {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr hwnd,[In,Out]int[] p);
  [DllImport("user32.dll")] static extern int GetWindowLongW(IntPtr hwnd,int index);
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams {
    get {
      CreateParams value=base.CreateParams; value.ExStyle|=0x08000000;
      if(File.Exists("state-check")){
        if(File.Exists("restore"))value.Style |= 0x01000000; // WS_MAXIMIZE on creation, never activate with ShowWindow.
        value.ExStyle |= 0x20; // Let user input pass through this layered fixture.
      }
      return value;
    }
  }
  readonly Timer timer=new Timer {Interval=20};
  readonly Stopwatch uptime=Stopwatch.StartNew();
  readonly Stopwatch idle=Stopwatch.StartNew();
  IntPtr initial=GetForegroundWindow();
  Point pointer;
  uint clipboard=GetClipboardSequenceNumber();
  public Fixture(){
    Text="Kite isolated controls";
    ShowInTaskbar=false;
    StartPosition=FormStartPosition.Manual;
    Location=new Point(-16000,-16000);
    ClientSize=new Size(480,360);
    if(File.Exists("state-check"))Opacity=0.04;
    if(File.Exists("placement")||File.Exists("paced")){
      var work=Screen.PrimaryScreen.WorkingArea;
      if(work.Width<760||work.Height<600)throw new InvalidOperationException("Insufficient work area");
      Location=new Point(work.Left+48,work.Top+48);
      Move+=delegate { File.AppendAllText("positions",Left+" "+Top+"\n"); };
      Resize+=delegate { File.AppendAllText("sizes",Width+" "+Height+"\n"); };
    }
    var box=new CheckBox { Text="Auto save", AccessibleName="Auto save",Top=12,Left=12,Width=160 };
    var label=new Label { Text="Changes 0",Top=56,Left=12,Width=160 };
    Controls.Add(box);
    Controls.Add(label);
    var field=new TextBox { AccessibleName="Notes",Left=12,Top=90,Width=180 };
    var secret=new TextBox { AccessibleName="Private field",Left=12,Top=166,Width=180,UseSystemPasswordChar=true,Text="private-marker" };
    var options=new ListBox { AccessibleName="Options",Left=210,Top=12,Width=180,Height=120 };
    options.Items.AddRange(new string[]{"Alpha","Beta","Gamma"});
    options.SelectedIndex=0;
    options.SelectedIndexChanged+=delegate {File.WriteAllText("selection-event",options.SelectedIndex.ToString());};
    field.TextChanged+=delegate {File.WriteAllText("notes",field.Text);};
    secret.TextChanged+=delegate {File.WriteAllText("secret-changed","yes");};
    Controls.AddRange(new Control[]{field,secret,options});
    int count=0;
    box.CheckedChanged+=delegate {
      label.Text="Changes "+(++count);
      File.AppendAllText("changes",box.Checked?"on\n":"off\n");
    };
    Shown+=delegate {uptime.Restart();timer.Start();};
    bool ready=false;
    timer.Tick+=delegate {
      // Establish a quiet baseline before granting this fixture any control.
      if(!ready&&(GetForegroundWindow()!=initial||clipboard!=GetClipboardSequenceNumber())){
        initial=GetForegroundWindow();clipboard=GetClipboardSequenceNumber();idle.Restart();
      }
      if(GetForegroundWindow()==Handle||(ready&&(GetForegroundWindow()!=initial||pointer!=Cursor.Position||clipboard!=GetClipboardSequenceNumber()))){
        File.WriteAllText("interference","at "+uptime.ElapsedMilliseconds+"ms foreground="+(GetForegroundWindow()!=initial)+" cursor="+(ready&&pointer!=Cursor.Position)+" clipboard="+(clipboard!=GetClipboardSequenceNumber()));
        Close();return;
      }
      if(!ready&&pointer!=Cursor.Position){
        pointer=Cursor.Position;
        idle.Restart();
      }
      if(!ready&&uptime.ElapsedMilliseconds>400&&idle.ElapsedMilliseconds>4500){
        ready=true;
        if(File.Exists("state-check")){
          var p=new int[11];p[0]=44;
          if(!GetWindowPlacement(Handle,p))throw new InvalidOperationException("Cannot verify placement");
          File.WriteAllText("placement-facts",String.Join(" ",p)+" "+GetWindowLongW(Handle,-16).ToString("X8")+" "+GetWindowLongW(Handle,-20).ToString("X8")+" "+Screen.FromHandle(Handle).WorkingArea.ToString());
          var normal=RestoreBounds;
          File.WriteAllText("initial-state",WindowState+" "+normal.X+" "+normal.Y+" "+normal.Width+" "+normal.Height);
        }
        File.WriteAllText("created",Process.GetCurrentProcess().StartTime.ToFileTimeUtc().ToString());
        File.WriteAllText("ready",Process.GetCurrentProcess().Id+" w-"+Handle.ToInt64());
      }
      if(File.Exists("read-selection")&&!File.Exists("selection"))
        File.WriteAllText("selection",options.SelectedIndex+" "+options.GetSelected(1)+" "+options.Items[options.SelectedIndex]+" "+options.SelectedItem);
      if(File.Exists("read-placement")&&!File.Exists("current-placement"))
        File.WriteAllText("current-placement",WindowState+" "+Left+" "+Top+" "+Width+" "+Height);
      if(File.Exists("stop")||uptime.ElapsedMilliseconds>120000)Close();
    };
  }
  [STAThread] static void Main(){
    if(File.Exists("placement"))SetProcessDpiAwarenessContext(new IntPtr(-4));
    Application.EnableVisualStyles();Application.Run(new Fixture());
  }
}
`;

async function verify(root: string) {
  const restore = process.argv.includes('--restore');
  const requested = ['maximize', 'minimize'].find((method) => process.argv.includes('--' + method));
  const placement = restore || !!requested || process.argv.includes('--placement');
  const paced = process.argv.includes('--paced');
  assert(!(placement && paced));
  if (paced) writeFileSync(join(root, 'paced'), '');
  if (placement) writeFileSync(join(root, 'placement'), '');
  if (restore) writeFileSync(join(root, 'restore'), '');
  if (restore || requested) writeFileSync(join(root, 'state-check'), '');
  const reviews: string[] = [];
  const app = `KiteControl${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const exe = join(root, `${app}.exe`);
  const source = join(root, 'control.cs');
  writeFileSync(source, formSource);
  execFileSync(
    join(process.env.SystemRoot!, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    [
      '/nologo',
      '/target:winexe',
      '/r:System.Drawing.dll',
      '/r:System.Windows.Forms.dll',
      `/out:${exe}`,
      source,
    ],
    { cwd: root, windowsHide: true },
  );
  const assets = await buildTraceEngineAssets(join(root, 'engine'));
  const executor = windowsComputerExecutor(assets.directory);
  assert(executor);
  const program = Bun.resolveSync('agent-desktop/bin/agent-desktop-win32-x64.exe', import.meta.dir);
  const digest = launchIdentity(program, true).digest!;
  const tool = createWindowsComputerTool(executor.create, {}, program, digest);
  const child = spawn(exe, [], { cwd: root, stdio: 'ignore', windowsHide: true });
  const exited = once(child, 'exit');
  const interference = join(root, 'interference');
  const ready = join(root, 'ready');
  const changes = () => readFileSync(join(root, 'changes'), 'utf8').trim().split(/\r?\n/);
  try {
    const deadline = performance.now() + 60000;
    while (!existsSync(ready) && child.exitCode === null && performance.now() < deadline)
      await delay(50);
    assert(existsSync(ready), 'Fixture did not become ready');
    const [pid, windowId] = readFileSync(ready, 'utf8').split(' ');
    assert.equal(Number(pid), child.pid);
    assert.match(windowId!, /^w-\d+$/);
    const capability = windowsComputerCapability({ app }, digest);
    assert(capability.guiTarget);
    async function run(code: string) {
      assert.equal(child.exitCode, null);
      const executionId = randomUUID();
      return tool.execute({ app, code }, {
        signal: AbortSignal.timeout(45000),
        executionId,
        operations: {
          async ensure({
            request,
          }: {
            request: {
              definitionId: string;
              input: {
                method: string;
                window: string;
                app: string;
                parent: string;
                identity: string;
                requireReview: boolean;
              };
            };
          }) {
            assert(placement || paced);
            assert.equal(request.definitionId, 'computer.action');
            assert.equal(request.input.parent, executionId);
            assert.equal(request.input.app, app);
            assert.equal(request.input.window, windowId);
            assert.equal(request.input.requireReview, true);
            assert.match(request.input.identity, /^[0-9a-f]{64}$/);
            assert.equal(child.exitCode, null);
            assert.equal(Number(pid), child.pid);
            assert.equal(
              request.input.method,
              (requested
                ? [requested]
                : restore
                  ? ['restore']
                  : paced
                    ? ['type']
                    : ['moveWindow', 'resizeWindow'])[reviews.length],
            );
            reviews.push(request.input.method);
            return { id: randomUUID() };
          },
          async wait() {
            return {
              status: 'succeeded',
              parentExecutionId: executionId,
              sessionId: 'fixture',
              definitionId: 'computer.action',
              authorization: { dispatched: true },
            };
          },
        },
        sessionId: 'fixture',
        dispatchAuthorization: {
          revision: 'test',
          snapshot: { namespace: 'builtin.permissions', version: '1', data: { mode: 'full' } },
          acceptedGrant: {
            contractId: 'builtin.gui.session',
            scope: { tool: 'computer.execute', ...capability.guiTarget },
          },
        },
      } as unknown as ToolContext);
    }
    if (paced) {
      const report = await run(`
        const windowId=${JSON.stringify(windowId)};
        const destination=await computer.find({windowId,text:'NOTES',exact:true,actions:['type']});
        if(destination.totalMatches!==1)throw Error('missing destination');
        const result=await computer.type({ref:destination.matches[0].ref,text:'test',intervalMs:80});
        const matched=await computer.find({windowId,value:'TEST',exact:true,count:true});
        const trace=await computer.traceShow({action:'type'});
        ({result,matched,trace})`);
      assert.equal(report.outcome, 'succeeded', report.content);
      const { result, matched, trace } = JSON.parse(report.content).value;
      assert.deepEqual(trace, {
        source: 'kite.computer.execute',
        totalEvents: 3,
        matchedEvents: 1,
        truncated: false,
        events: [
          { sequence: 2, action: 'type', outcome: 'succeeded', delivery: 'delivered_verified' },
        ],
      });
      assert.equal(result.delivery, 'delivered_verified');
      assert.deepEqual(reviews, ['type']);
      assert.equal(matched.totalMatches, 1);
      assert.equal(readFileSync(join(root, 'notes'), 'utf8'), 'test');
      assert.equal(existsSync(join(root, 'secret-changed')), false);
      console.log({ reviews, delivery: result.delivery, matched: matched.totalMatches });
      return;
    }
    if (requested) {
      const initial = readFileSync(join(root, 'initial-state'), 'utf8');
      assert.match(initial, /^Normal /);
      const result = await run(`
        const windowId=${JSON.stringify(windowId)};
        const before=await computer.snapshot({windowId});
        const effect=await computer.${requested}({windowId,state:before.state});
        const after=(await computer.listWindows()).windows;
        ({effect,after})`);
      writeFileSync(join(root, 'read-placement'), '');
      for (
        let i = 0;
        i < 40 && !existsSync(join(root, 'current-placement')) && child.exitCode === null;
        i++
      )
        await delay(50);
      const observed = readFileSync(join(root, 'current-placement'), 'utf8');
      console.log({ reviews, initial, observed, outcome: result.outcome });
      assert.equal(result.outcome, 'succeeded', result.content);
      const { effect, after } = JSON.parse(result.content).value;
      assert.deepEqual(reviews, [requested]);
      assert.equal(effect.delivery, 'delivered_verified');
      assert.equal(effect[requested + 'd'], true);
      assert.equal(observed.split(' ')[0], requested === 'maximize' ? 'Maximized' : 'Minimized');
      assert.equal(after.length, 1);
      assert.equal(after[0].id, windowId);
      assert.equal(after[0].focused, false);
      assert.equal(after[0].minimized, requested === 'minimize');
      if (requested === 'maximize') assert.deepEqual(after[0].bounds, effect.bounds);
      return;
    }
    if (restore) {
      const initial = readFileSync(join(root, 'initial-state'), 'utf8');
      console.log('Test window placement', readFileSync(join(root, 'placement-facts'), 'utf8'));
      assert.match(initial, /^Maximized /);
      const result = await run(`
        const windowId=${JSON.stringify(windowId)};
        const before=await computer.snapshot({windowId});
        const restored=await computer.restore({windowId,state:before.state});
        const after=(await computer.listWindows()).windows;
        ({restored,after})`);
      writeFileSync(join(root, 'read-placement'), '');
      for (
        let i = 0;
        i < 40 && !existsSync(join(root, 'current-placement')) && child.exitCode === null;
        i++
      )
        await delay(50);
      const observed = readFileSync(join(root, 'current-placement'), 'utf8');
      console.log({ reviews, initial, observed, outcome: result.outcome });
      assert.equal(result.outcome, 'succeeded', result.content);
      const { restored, after } = JSON.parse(result.content).value;
      assert.deepEqual(reviews, ['restore']);
      assert.equal(restored.delivery, 'delivered_verified');
      assert.equal(observed, initial.replace(/^Maximized /, 'Normal '));
      assert.equal(after.length, 1);
      assert.equal(after[0].id, windowId);
      assert.equal(after[0].focused, false);
      assert.deepEqual(after[0].bounds, restored.bounds);
      return;
    }
    if (placement) {
      const report = await run(`
        const windowId=${JSON.stringify(windowId)};
        const list=async()=>{const {windows}=await computer.listWindows();
          if(windows.length!==1||windows[0].id!==windowId||windows[0].focused!==false)throw Error('target changed');
          return windows[0].bounds;};
        const before=await list();
        const snapshot=async()=>(await computer.snapshot({windowId})).state;
        const moved=await computer.moveWindow({windowId,state:await snapshot(),x:before.x+24,y:before.y+20});
        const resized=await computer.resizeWindow({windowId,state:await snapshot(),width:before.width+32,height:before.height+24});
        const after=await list();
        ({before,moved,resized,after})`);
      assert.equal(report.outcome, 'succeeded', report.content);
      const { before, moved, resized, after } = JSON.parse(report.content).value;
      assert.deepEqual(reviews, ['moveWindow', 'resizeWindow']);
      assert.equal(moved.delivery, 'delivered_verified');
      assert.equal(resized.delivery, 'delivered_verified');
      assert.deepEqual(after, {
        x: before.x + 24,
        y: before.y + 20,
        width: before.width + 32,
        height: before.height + 24,
      });
      assert.equal(
        readFileSync(join(root, 'positions'), 'utf8').trim().split('\n').at(-1),
        `${after.x} ${after.y}`,
      );
      assert.equal(
        readFileSync(join(root, 'sizes'), 'utf8').trim().split('\n').at(-1),
        `${after.width} ${after.height}`,
      );
      console.log({ reviews, moved: moved.delivery, resized: resized.delivery, verified: true });
      return;
    }
    const setup = `
      const {windows}=await computer.listWindows();
      const windowId=windows[0].id;
      if(windows.length!==1 || windowId!==${JSON.stringify(windowId)})throw Error('unexpected target');
      const find=async()=>{const r=await computer.find({windowId,role:'checkbox',name:'Auto save',exact:true});
        if(r.totalMatches!==1||r.truncated)throw Error('checkbox ambiguity');
        return r.matches[0].ref;};
      const ref=await find();`;
    const first = await run(`${setup}
      const apps=await computer.listApps();
      const displays=await computer.listDisplays({windowId});
      const surfaces=await computer.listSurfaces({windowId});
      const role=await computer.get({ref,property:'role'});
      const initial=await computer.is({ref,property:'checked'});
      const wait=await computer.waitFor({element:ref,predicate:'enabled'});
      const checked=await computer.check({ref});
      const next=await find();
      const now=await computer.is({ref:next,property:'checked'});
      const again=await computer.check({ref:next});
      const trace=await computer.traceShow({action:'check'});
      ({role,initial,wait,checked,now,again,surfaces,apps,displays,trace})`);
    assert.equal(first.outcome, 'succeeded', first.content);
    const receipt = JSON.parse(first.content).value;
    assert.equal(receipt.trace.matchedEvents, 2);
    assert.deepEqual(
      receipt.trace.events.map((item: { delivery: string }) => item.delivery),
      ['delivered_verified', 'not_delivered'],
    );
    assert.equal(receipt.apps.apps.length, 1);
    assert.equal(receipt.displays.windowId, windowId);
    assert.deepEqual(
      receipt.displays.displays,
      [],
      'the off-screen fixture must not reveal attached displays',
    );
    assert.equal(receipt.apps.apps[0].pid, child.pid);
    assert.match(receipt.apps.apps[0].processInstance, /^windows-proc-v1:\d+:\d+$/);
    const created = BigInt(readFileSync(join(root, 'created'), 'utf8'));
    assert.equal(
      receipt.apps.apps[0].processInstance,
      `windows-proc-v1:${created / 10000000n}:${created % 10000000n}`,
    );
    assert.deepEqual(receipt.role, { property: 'role', value: 'checkbox' });
    assert.deepEqual(receipt.initial, { property: 'checked', applicable: true, result: false });
    assert.deepEqual(receipt.now, { property: 'checked', applicable: true, result: true });
    assert.equal(receipt.wait.found, true);
    assert.equal(receipt.checked.delivery, 'delivered_verified');
    assert.deepEqual(receipt.again, { delivery: 'not_delivered', alreadyInState: true });
    assert.equal(receipt.surfaces.windowId, windowId);
    assert.deepEqual(changes(), ['on']);
    const stale = await run(`${setup}
      const fresh=await find();
      try{await computer.uncheck({ref})}catch{}
      await computer.uncheck({ref:fresh})`);
    assert.equal(stale.outcome, 'failed', stale.content);
    assert.match(stale.content, /computer_target_unavailable/);
    assert.deepEqual(changes(), ['on']);
    const last = await run(`${setup}
      const sent=await computer.uncheck({ref});
      const observed=await computer.waitFor({windowId,text:'CHANGES  2',count:1});
      const gone=await computer.waitFor({windowId,text:'Changes 1',count:0});
      const unchecked=await computer.find({windowId,states:['checked=false'],actions:['check'],count:true});
      const readback=await computer.waitFor({windowId,text:'Changes 2'});
      const root=readback.controls.find(c=>c.role==='checkbox').ref;
      const scoped=await computer.snapshot({windowId,root,includeBounds:true});
      const control=scoped.controls.find(c=>c.role==='checkbox');
      const final=await computer.is({ref:control.ref,property:'checked'});
      ({sent,final,count:observed.count,gone:gone.count,unchecked,scoped:scoped.complete&&control.bounds.width>0})`);
    assert.equal(last.outcome, 'succeeded', last.content);
    const result = JSON.parse(last.content).value;
    assert.equal(result.sent.delivery, 'delivered_verified');
    assert.equal(result.final.result, false);
    assert.equal(result.scoped, true);
    assert.equal(result.count, 1);
    assert.equal(result.gone, 0);
    assert.deepEqual(result.unchecked, { matches: [], totalMatches: 1, truncated: false });
    assert.deepEqual(changes(), ['on', 'off']);
    const probe = await run(`${setup}
      const view=await computer.snapshot({windowId});
      ({privateVisible:JSON.stringify(view).includes('private-marker')||JSON.stringify(view).includes('Private field')})`);
    assert.equal(probe.outcome, 'succeeded', probe.content);
    assert.equal(JSON.parse(probe.content).value.privateVisible, false);
    const semantic = await run(`${setup}
      const lookup=async name=>{
        const found=await computer.find({windowId,name,exact:true});
        if(found.totalMatches!==1)throw Error('unavailable control');
        return found.matches[0];
      };
      const toggled=await computer.toggle({ref});
      const on=await computer.is({ref:await find(),property:'checked'});
      const field=await lookup('Notes');
      const written=await computer.setValue({ref:field.ref,text:'isolated note'});
      const live=await lookup('Notes');
      const matched=await computer.waitFor({element:live.ref,predicate:'value',value:'isolated note'});
      const list=await lookup('Options');
      const selected=await computer.select({ref:list.ref,value:'Beta'});
      ({toggled,on,written,matched,selected})`);
    assert.equal(semantic.outcome, 'succeeded', semantic.content);
    const actions = JSON.parse(semantic.content).value;
    assert.equal(actions.toggled.delivery, 'delivered_verified');
    assert.equal(actions.on.result, true);
    assert.equal(actions.written.delivery, 'delivered_verified');
    assert.equal(actions.matched.found, true);
    assert.equal(actions.selected.delivery, 'delivered_verified');
    assert.deepEqual(changes(), ['on', 'off', 'on']);
    assert.equal(readFileSync(join(root, 'notes'), 'utf8'), 'isolated note');
    writeFileSync(join(root, 'read-selection'), '');
    const selectedPath = join(root, 'selection');
    for (let i = 0; i < 40 && !existsSync(selectedPath); i++) await delay(50);
    const eventPath = join(root, 'selection-event');
    console.log({
      actions,
      selected: readFileSync(selectedPath, 'utf8'),
      selectionEvent: existsSync(eventPath) ? readFileSync(eventPath, 'utf8') : null,
    });
    // Some WinForms versions retain the previous SelectedItem and do not
    // raise SelectedIndexChanged for UIA. Verify only the native selection.
    assert.match(readFileSync(selectedPath, 'utf8'), /^1 True Beta (Alpha|Beta)$/);
    assert.equal(actions.selected.verification, 'native_selection');
    assert.equal(actions.selected.applicationEffect, 'unverified');
    assert.equal(existsSync(join(root, 'secret-changed')), false);
    console.log({ receipt, stale: stale.outcome, result, changes: changes() });
  } finally {
    const fallback = setTimeout(() => child.kill(), 3000);
    try {
      try {
        writeFileSync(join(root, 'stop'), '');
      } finally {
        await exited;
      }
    } finally {
      clearTimeout(fallback);
    }
    if (existsSync(interference))
      assert.fail(`Desktop interference: ${readFileSync(interference, 'utf8')}`);
    assert.equal(child.exitCode, 0);
  }
}

if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Windows x64 required');
const root = mkdtempSync(join(tmpdir(), 'kite-native-controls-'));
try {
  await verify(root);
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}

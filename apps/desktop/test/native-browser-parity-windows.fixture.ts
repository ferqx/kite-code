import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import { initializeDesktopBuildEnvironment } from '../../../scripts/development/windows-desktop-environment';
import { initializeLivePermissionFixture } from '../../service/test/fixtures/live-permission-fixture';
import {
  localModelConfiguration,
  ownedUserConfiguration,
} from '../../service/test/fixtures/user-configuration-fixture';
import { buildNativePermissionFixture } from './native-permission-build.fixture';

assert.ok(process.platform === 'win32' && process.arch === 'x64');
initializeDesktopBuildEnvironment();
const root = join(import.meta.dir, '../.cache', 'browser-parity-' + randomUUID());
privateDirectory(root);
console.log('Test output', root);
const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'desktop' });
const workspace = join(root, 'workspace');
mkdirSync(workspace);
const store = await openSqliteStore(profile);
const { storeId: expectedStoreId } = await store.getMetadata();
const scope = { expectedStoreId, subjectId: 'local-user', workspaceId: 'parity' };
await store.createWorkspace({
  ...scope,
  id: scope.workspaceId,
  name: 'Kite browser fixture',
  rootUri: pathToFileURL(workspace).href,
});
const runtime = createRuntime({
  store,
  permissions: {
    authorize: async () => {
      throw Error('unexpected_seed_execution');
    },
  },
});
try {
  for (const sessionId of ['form', 'other']) {
    await store.createSession({
      ...scope,
      sessionId,
      commandId: 'create-' + sessionId,
      title: 'Browser ' + sessionId,
    });
    await initializeLivePermissionFixture({
      ...scope,
      sessionId,
      profile,
      runtime,
      mode: 'auto',
      trusted: true,
    });
  }
} finally {
  await runtime.close();
}
const { app, electron } = await buildNativePermissionFixture(root, profile);
const effects: string[] = [];
const posted: string[] = [];
let printChanges = 0;
let downloads = 0;
const uploads: string[] = [];
writeFileSync(join(workspace, 'sample.txt'), 'Approved sample 071', { flag: 'wx' });
writeFileSync(join(workspace, 'second.txt'), 'Another sample 072', { flag: 'wx' });
const results: Record<string, string> = {};
const calls = new Set<string>();
const form = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Ticket search</title>
<main><h1>City tickets</h1>
<form><label>Destination <input id="city" data-testid="station" placeholder="City" autocomplete="off"></label>
<label><input type="checkbox" id="early">Morning</label>
<select aria-label="Travel"><option value="ride">Bike</option><option value="walk">Walk</option></select>
<button title="Run query">Search</button><button type="button" disabled>Blocked</button>
<p role="status" id="receipt">Ready</p></form>
<iframe name="terms" title="Reference" src="/terms"></iframe></main>
<script>
const form=document.querySelector('form');
form.onsubmit=async e=>{e.preventDefault()
 const receipt=document.querySelector('#receipt');receipt.textContent='Pending'
 const data=[document.querySelector('#city').value,document.querySelector('#early').checked,document.querySelector('select').value]
 const response=await fetch('/effect',{method:'POST',body:JSON.stringify(data)})
 receipt.textContent=await response.text()
}
</script></html>`;
function program(key: string, origin: string) {
  const url = JSON.stringify(origin + '/form');
  if (key === 'BATCH')
    return `const tab=await browser.open(${JSON.stringify(origin + '/batch')})
    await tab.waitForLoadState('load',5000)
    const panels=await tab.batch.frames(await tab.frames())
    const rows=['Amber','Slate','Jade'].map(key=>({key,requireText:key+' open',steps:[
      {action:'fill',label:key+' note',value:key+' details'},
      {action:'click',role:'button',name:'Apply '+key}
    ],expectText:'Posted '+key}))
    const part=await tab.batch.run('updates',rows,{allowWrite:true,limit:1})
    const saved=await tab.batch.status('updates')
    const rest=await tab.batch.run('updates',rows,{allowWrite:true})
    const repeat=await tab.batch.run('updates',rows,{allowWrite:true})
    const review=await tab.batch.review('updates',rows)
    const pages=['first','second'].map(key=>({key,url:${JSON.stringify(origin)}+'/'+key}))
    const one=await browser.batch.read('sources',pages,{limit:1})
    const two=await browser.batch.read('sources',pages)
    const alpha=await browser.tabs.new(${JSON.stringify(origin + '/batch-panel-a')},{waitUntil:'load'})
    await browser.tabs.new(${JSON.stringify(origin + '/batch-panel-b')},{waitUntil:'load'})
    const passive=await browser.batch.tabs([tab.id,alpha.id])
    return await browser.finish({result:{panels:panels.items.map(x=>x.text),first:part.verified,pending:saved.pending,
      states:rest.states,repeat:repeat.items.length,read:[one.read,two.read],review:review.items.map(x=>x.receipt),
      passive:passive.items.map(x=>x.status)}})`;
  if (key === 'FORM')
    return `const tab=await browser.open(${url})
 await tab.waitForLoadState('domcontentloaded',5000)
 await tab.waitForURL(${url},5000)
 await tab.waitForLoadState("load",5000)
 const terms=await tab.frame({name:"terms"})
 const detail=await terms.snapshot()
 if(!detail.text.includes("Fare 028")||detail.snapshot.includes('[ref=')||terms.main().id!==tab.id)throw Error('frame read failed')
 const before=await tab.snapshot()
 const dest=tab.getByLabel("Destination")
 const count=await dest.count()
 const testId=await tab.getByTestId("station").getAttribute("id")
 const placeholder=await tab.getByPlaceholder("City").count()
 await tab.getByTestId("station").waitFor({state:'attached',timeoutMs:5000})
 const enabled=await tab.getByRole("button",{name:"Blocked"}).isEnabled()
 const visible=await dest.isVisible()
 await dest.focus()
 await dest.fill("Hang")
 await dest.type("zhou")
 if(!(await dest.getValue()).matchesLastFill)throw Error('unconfirmed city')
 if((await dest.getHTML())!=='<input>')throw Error('unexpected field structure')
 const check=tab.getByLabel("Morning")
 await check.check()
 const checked=await check.isChecked()
 await check.check()
 await tab.getByLabel("Travel").selectOption({label:"Walk"})
 const search=tab.getByTitle('Run query')
 await tab.getByRole("button",{name:"Search"}).waitFor({state:"visible",timeoutMs:5000})
 await search.click()
 const line=await tab.waitForText("Receipt 024",5000)
 const changes=await tab.diffSnapshot(before)
 const report=await tab.a11y()
 return await browser.finish({result:{count,testId,placeholder,enabled,visible,checked,line,changes:changes.added.length,controls:report.controls}})
 `;
  if (key === 'WINDOW')
    return `const t=await browser.windows.new(${JSON.stringify(origin + '/independent')},{label:'outside'})
 await t.waitForText('Window visible',5000)
 await t.waitForTimeout(1200)
 const state=await t.snapshot()
 return await browser.finish({result:{visible:state.text.includes('Window visible'),retained:state.text.includes('Original instance')}})`;
  if (key === 'KEEP')
    return `const t=await browser.tabs.new(${JSON.stringify(origin + '/keep')},{label:'timer'})
 await t.waitForLoadState('load')
 const live=await t.keep('live',{timeoutMs:8500})
 await t.waitForText('Clock running',6000)
 const normal=await t.keep('throttled')
 return await browser.finish({result:[live.mode,normal.mode]})`;
  if (key === 'FREEZEGUARD')
    return `const t=await browser.tabs.new(${JSON.stringify(origin + '/focused')})
 await t.waitForLoadState('load',5000)
 return await t.keep('frozen')`;
  if (key === 'NESTED')
    return `const t=await browser.open(${JSON.stringify(origin + '/nested')})
 await t.waitForLoadState('load',5000)
 const parent=await t.frame({name:'parent'})
 const child=await parent.frame({name:'inner'})
 const button=child.getByRole('button',{name:'Apply city'})
 const detail=await button.getStyles(),box=await button.getBox()
 const audit=await child.a11y({tags:['names']})
 const state=await button.getAttribute('aria-busy')
 await child.getByLabel('City').fill('Hangzhou')
 await button.click()
 const receipt=await child.waitForText('City accepted',5000)
 if(receipt!=='City accepted once') throw Error('wrong child receipt')
 const line=await t.waitForText('Nested applied once',5000)
 return await browser.finish({result:{line,ok:!!detail.display&&box.width>0&&audit.findings.length===0&&state==='false'}})`;
  if (key === 'SITE' || key === 'DECLINE')
    return `const t=await browser.tabs.new(${JSON.stringify(origin + '/tools')},{webMCP:true,label:'tools'})
 await t.waitForLoadState('load',5000)
 const catalog=await t.webMCP.list({tool:'sample_echo'})
 if(catalog.tools.length!==1)throw Error('unexpected tool')
 if(!catalog.tools.some(x=>x.name==='sample_echo'&&x.invocable&&x.inputKeys.includes('city')))throw Error('unavailable site tool')
 const echo=await t.webMCP.invoke('sample_echo',{city:'Paris'})
 if(echo.status!=='completed'||echo.output!=='sample-ok')throw Error('result unavailable')
 await t.webMCP.list()
 const pending=await t.webMCP.invoke('sample_wait',{},{detach:true})
 const waiting=await t.webMCP.result(pending.handle,100)
 return {id:t.id,handle:pending.handle,echo:echo.output,status:waiting.status}`;
  if (key === 'SITEEND') {
    const pending = JSON.parse(results.PENDING!).value;
    return `const t=browser.page(${JSON.stringify(pending.id)})
 const cancelled=await t.webMCP.cancel(${JSON.stringify(pending.handle)},5000)
 return await browser.finish({result:cancelled.status})`;
  }
  if (key === 'TYPED')
    return `const t=await browser.open(${JSON.stringify(origin + '/typing')},{waitUntil:'networkidle',timeoutMs:9000})
 const view=await t.snapshot()
 if(!view.text.includes('Requests finished'))throw Error('premature idle')
 const field=t.getByLabel('City')
 await field.highlight(150)
 await field.focus()
 await t.keyboard.insertText('May')
 await t.keyboard.type(' West',{delayMs:20})
 await t.waitForText('Entry confirmed',3000)
 await field.type('East',{clear:true,delayMs:20})
 await t.waitForText('Field replaced',3000)
 await t.getByRole('button',{name:'Options'}).click({button:'right',modifiers:['Shift']})
 const result=await t.waitForText('Options opened',3000)
 return await browser.finish({result})`;
  if (key === 'CLOSE')
    return `const t=await browser.open(${JSON.stringify(origin + '/links')})
 const view=await t.read({scope:{role:'heading'},filter:'Destination',outline:true})
 const links=await t.snapshot({includeUrls:true,maxLinks:12})
 if(links.urlsIncomplete||links.urls.length!==1)throw Error('link missing')
 const diff=await t.diffSnapshot(links,{includeUrls:true,maxLinks:12})
 if(diff.added.length||diff.removed.length)throw Error('unexpected link difference')
 if(view.outline[0]!=='Destination options')throw Error('missing heading')
 const target=await t.getByRole('link',{name:'Open',exact:false}).click({newTab:true})
 const next=await browser.tabs.select(target.tabId)
 await next.waitForText('Temporary page',3000)
 return await next.close()`;
  if (key === 'FLOW')
    return `const t=await browser.tabs.new(${JSON.stringify(origin + '/recipe')},{label:'checklist',waitUntil:'load',timeoutMs:5000})
 const same=await browser.tabs.select({label:'checklist'})
 if(same.id!==t.id||!(await browser.tabs.list()).some(e=>e.id===t.id&&e.label==='checklist'))throw Error('wrong label')
 const saved=await t.flows.save('record',[{action:'fill',label:'Destination',field:'city'},{action:'click',role:'button',name:'Apply'}])
 if(!saved.writes||(await t.flows.steps('record')).length!==2||(await t.flows.list()).length!==1)throw Error('bad steps')
 const ran=await t.flows.run('record',{fields:{city:'Hangzhou'},allowWrite:true})
 const line=await t.waitForText('Applied once',5000)
 const audit=await t.a11y({scope:{role:'button',name:'Apply'},rules:['unnamed_controls']})
 if(!audit.scopeLine||audit.rules[0]!=='unnamed_controls'||audit.findings.length)throw Error('scoped checks missing')
 const tools=await t.webMCP.list()
 return await browser.finish({result:{line,ok:ran.completed,canInvoke:tools.invocable}})`;
  if (key === 'LONG')
    return `const t=await browser.open(${JSON.stringify(origin + '/tall')})
 await t.waitForLoadState('load',5000)
 const picture=await t.screenshot({fullPage:true})
 const same=await t.screenshot({fullPage:true,ifChanged:picture.imageRef})
 if(same.changed!==false||same.imageRef)throw Error('repeated full-page evidence')
 return await browser.finish({result:{height:picture.height,evidence:picture.evidenceOnly}})`;
  if (key === 'PROMPT')
    return `const t=await browser.open(${JSON.stringify(origin + '/prompt')})
 const click=await t.getByRole('button',{name:'Enter city'}).click()
 if(!click?.dialogOpened)return await browser.finish({result:await t.waitForText('Host does not expose prompt',3000)})
 const dialogs=(await t.dialogs()).dialogs
 if(dialogs.length!==1||dialogs[0].type!=='prompt')throw Error('wrong dialog')
 await t.dialog(dialogs[0].dialogRef,'accept','Hangzhou')
 return await browser.finish({result:await t.waitForText('City saved',5000)})`;
  if (key === 'BLOB')
    return `const t=await browser.open(${JSON.stringify(origin + '/blob')})
 const receipt=await t.getByRole('link',{name:'Generated file'}).download()
 return await browser.finish({result:{bytes:receipt.bytes,done:receipt.completed,name:receipt.name}})`;
  if (key === 'CHILD')
    return `const t=await browser.open(${JSON.stringify(origin + '/embedded')})
 await t.waitForLoadState('load',5000)
 const child=await t.frame({name:'details'})
 const field=child.getByLabel('Location')
 if(await field.count()!==1||!(await field.isEnabled()))throw Error('frame lookup')
 await field.fill('West')
 await field.type(' Lake')
 const saved=child.getByLabel('Morning shift')
 await saved.check()
 await saved.check()
 const checked=await saved.isChecked()
 await child.getByRole('button',{name:'Apply'}).click()
 const message=await t.waitForText('West Lake confirmed',5000)
 return await browser.finish({result:{message,checked}})`;
  if (key === 'SCREEN')
    return `const t=await browser.open(${JSON.stringify(origin + '/sheet')})
 await t.waitForLoadState('load',5000)
 const section={scope:{role:'main'},delta:true,includeUrls:true}
 const first=await t.snapshot(section)
 const same=await t.snapshot(section)
 if(first.delta!==null||same.delta.added.length||same.delta.removed.length||same.urlsIncomplete||
    same.urls.length!==1||same.urls[0].url!==${JSON.stringify(origin + '/report.txt')}||
    !same.snapshot.startsWith('- main')||same.elements.find(el=>el.ref===same.urls[0].ref)?.role!=='link')
   throw Error('snapshot options')
 const a=await t.screenshot({fullPage:true})
 const b=await t.screenshot({annotate:true})
 const c=await t.screenshot({format:'jpeg',quality:83})
 const d=await t.getByRole('button',{name:'Read'}).screenshot()
 return await browser.finish({result:{width:a.width,marks:b.annotations.length,jpeg:c.mediaType,element:d.width>0&&d.width<a.width&&d.width===d.clip.width&&d.height===d.clip.height,proofs:[a,b,c,d].every(v=>v.evidenceOnly)}})`;
  if (key === 'RECEIVE')
    return `const t=await browser.open(${JSON.stringify(origin + '/sheet')})
 const file=await t.getByRole('link',{name:'Download local report'}).download({timeoutMs:1})
 if(file.completed!==false)throw new Error('expected pending download')
 const verified=await t.waitForDownload(file.downloadId)
 const printed=await t.pdf()
 return await browser.finish({result:{bytes:verified.bytes,name:verified.name,done:verified.completed,print:printed.name}})`;
  if (key === 'SHARE' || key === 'CANCELFILE' || key === 'MULTI')
    return `const t=await browser.open(${JSON.stringify(origin + (key === 'MULTI' ? '/many' : '/choose'))})
 await t.getByTestId('upload').upload()
 const message=await t.waitForText('Sample received',5000)
 return await browser.finish({result:message})`;
  if (key === 'OUTPUT')
    return `const t=await browser.open(${url})
 const a=await t.screenshot({clip:{x:0,y:0,width:64,height:64}})
 const b=await t.screenshot({clip:{x:0,y:0,width:64,height:64}})
 const unchanged=await t.screenshot({clip:{x:0,y:0,width:64,height:64},ifChanged:b.imageRef})
 if(unchanged.changed!==false||unchanged.imageRef)throw Error('expected same region')
 const delta=await t.diffScreenshot(a.imageRef,b.imageRef,0,{image:true})
 if(!delta.differenceImage||!delta.evidenceOnly)throw Error('missing difference mask')
 const file=await t.pdf()
 return await browser.finish({result:{count:delta.totalPixels,cropped:a.evidenceOnly,bytes:file.bytes}})`;
  if (key === 'GESTURE')
    return `const t=await browser.open(${JSON.stringify(origin + '/gestures')})
 await t.waitForLoadState("load",5000)
 const from={x:50,y:60}
 const move=await t.screenshot()
 await t.pointer({action:'move',imageRef:move.imageRef,from:{x:20,y:30},to:from,steps:3,durationMs:180})
 const tap=await t.screenshot()
 await t.pointer({action:'tap',imageRef:tap.imageRef,from})
 const swipe=await t.screenshot()
 await t.swipe({imageRef:swipe.imageRef,from,direction:'right',amount:125})
 await t.getByRole('button',{name:'Tap me'}).tap()
 await t.waitForText('Button tapped once',5000)
 const receipt=await t.waitForText('Touch ends 2',5000)
 return await browser.finish({result:receipt})`;
  if (key === 'COMPARE')
    return `const delta=await browser.diffURL(${JSON.stringify(origin + '/first')},${JSON.stringify(origin + '/second')},{screenshot:true,image:true,fullPage:true,scope:{role:'main'},waitUntil:'networkidle',timeoutMs:7000})
 return await browser.finish({result:delta})`;
  if (key === 'PROTECTED')
    return `const t=await browser.open(${JSON.stringify(origin + '/print-change')})
 const file=await t.pdf()
 return await browser.finish({result:{bytes:file.bytes}})`;
  if (key === 'STALE')
    return `const tabs=await browser.tabs.list({url:${url}})
 const t=await browser.tabs.select(tabs[0].id)
 const old=(await t.snapshot()).elements.find(e=>e.name==='Search').ref
 await t.snapshot()
 await t.click(old)`;
  if (key === 'STOP')
    return `const t=await browser.open(${url})
 await t.getByRole('button',{name:'Never appears'}).waitFor({state:'visible',timeoutMs:45000})
 await t.getByTitle('Run query').click()`;
  return `const t=await browser.open(${url})
 const view=await t.read()
 return await browser.finish({result:view.title})`;
}
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(req) {
    const { pathname, origin } = new URL(req.url);
    const html = (body: string) =>
      new Response('<!doctype html><meta charset="utf-8">' + body, {
        headers: { 'content-type': 'text/html;charset=utf-8' },
      });
    if (pathname === '/links')
      return html('<h1>Destination options</h1><a href="/temporary">Open details</a>');
    if (pathname === '/temporary')
      return html('<title>Temporary</title><main>Temporary page</main>');
    if (pathname === '/independent')
      return html(`<title>Independent</title><h1>Original instance</h1><p></p>
        <script>const update=()=>{if(!document.hidden)document.querySelector('p').textContent='Window visible'}
        document.addEventListener('visibilitychange',update);update()</script>`);
    if (pathname === '/focused') return html('<title>Focused</title><p>Keep visible</p>');
    if (pathname === '/keep')
      return html(`<title>Schedule</title><p>Starting</p><script>
        let ticks=0;
        setInterval(()=>{if(++ticks===40)document.querySelector('p').textContent='Clock running'},40)
      </script>`);
    if (pathname === '/batch')
      return html(`<main>${['Amber', 'Slate', 'Jade'].map((key) => '<div><p>' + key + (key === 'Slate' ? ' closed' : ' open') + '</p><label>' + key + ' note<input></label><button>Apply ' + key + '</button></div>').join('')}
    <iframe src="/batch-panel-a"></iframe><iframe src="/batch-panel-b"></iframe></main>
    <script>for(const b of document.querySelectorAll('button'))b.onclick=()=>{
      const key=b.textContent.slice(6), d=b.parentNode;
      if(d.querySelector('input').value===key+' details')fetch('/batch-receipt?key='+key,{method:'POST'}).then(r=>r.text()).then(t=>d.querySelector('p').textContent=t)
    }</script>`);
    if (pathname === '/batch-panel-a' || pathname === '/batch-panel-b')
      return html('<p>Panel ' + pathname.slice(-1) + '</p>');
    if (pathname === '/batch-receipt') {
      const key = new URL(req.url).searchParams.get('key')!;
      posted.push(key);
      await Bun.sleep(350);
      return new Response('Posted ' + key + ' #' + posted.length);
    }
    if (pathname === '/nested')
      return html(
        '<main><p>Pending</p><iframe width="610" height="350" name="parent" src="/nested-parent"></iframe></main>',
      );
    if (pathname === '/nested-parent')
      return html('<iframe width="500" height="220" name="inner" src="/nested-inner"></iframe>');
    if (pathname === '/nested-inner')
      return html(`<title>City</title><main><label>City<input></label><button aria-busy="false">Apply city</button></main>
      <script>let calls=0;document.querySelector('button').onclick=()=>{if(document.querySelector('input').value!=='Hangzhou')return;
        top.document.querySelector('p').textContent=++calls===1?'Nested applied once':'Repeated';
        setTimeout(()=>{document.body.append(Object.assign(document.createElement('p'),{textContent:calls===1?'City accepted once':'Repeated'}))},650)}</script>`);
    if (pathname === '/tools')
      return html(`<title>Sample tools</title>
      <form toolname="sample_echo" tooldescription="Return a fixed sample" toolautosubmit><input name="city" toolparamdescription="City" required><button>Sample</button></form>
      <script>document.modelContext?.registerTool({name:'sample_wait',description:'Wait for cancellation',inputSchema:{type:'object',properties:{}},execute:async()=>new Promise(()=>{})});
      document.forms[0].onsubmit=e=>{e.preventDefault();document.title='Received '+document.querySelector('input').value;e.respondWith(Promise.resolve('sample-ok'))}</script>`);
    if (pathname === '/recipe')
      return html(`<title>Record</title><label>Destination<input></label><button>Apply</button><p></p><script>
    let applied=0
    document.querySelector('button').onclick=()=>document.querySelector('p').textContent=++applied===1&&document.querySelector('input').value==='Hangzhou'?'Applied once':'Unexpected'
    </script>`);
    if (pathname === '/tall')
      return html(
        '<style>*{margin:0}main{height:1800px;background:rgb(232,236,242)}footer{height:120px;background:rgb(24,72,152)}</style><main>TOP</main><footer>END</footer>',
      );
    if (pathname === '/typing')
      return html(`<title>Text input</title><label>City<input></label><button>Options</button><p></p><output></output>
      <script>
      fetch('/activity').then(r=>r.text()).then(t=>document.querySelector('p').textContent=t)
      const field=document.querySelector('input'),out=document.querySelector('output')
      field.oninput=()=>out.textContent=field.value==='May West'?'Entry confirmed':field.value==='East'?'Field replaced':''
      document.querySelector('button').oncontextmenu=e=>{e.preventDefault();if(e.button===2&&e.shiftKey)out.textContent='Options opened'}
      </script>`);
    if (pathname === '/activity') {
      await Bun.sleep(1100);
      return new Response('Requests finished');
    }
    if (pathname === '/prompt')
      return html(`<title>City</title><button>Enter city</button><p></p><script>
      document.querySelector('button').onclick=()=>{try{document.querySelector('p').textContent=prompt('City name','')==='Hangzhou'?'City saved':'No city'}catch(e){if(e.message==='prompt() is not supported.')document.querySelector('p').textContent='Host does not expose prompt';else throw e}}
      </script>`);
    if (pathname === '/blob')
      return html(`<title>File</title><a download="report.txt">Generated file</a><script>
      document.querySelector('a').href=URL.createObjectURL(new Blob(['Generated'],{type:'text/plain'}))
      </script>`);
    if (pathname === '/embedded')
      return html(
        '<title>Embed</title><main><iframe width="400" height="200" src="/details" name="details"></iframe><p id="answer"></p></main>',
      );
    if (pathname === '/details')
      return html(`<title>Details</title><label>Location<input></label><br>
      <label><input type="checkbox">Morning shift</label><br><button>Apply</button>
      <script>document.querySelector('button').onclick=()=>{
        const [location,checked]=document.querySelectorAll('input');
        if(checked.checked)parent.document.getElementById('answer').textContent=location.value+' confirmed';
      }</script>`);
    if (pathname === '/sheet')
      return html(
        '<title>Report</title><main><h1>Public sheet</h1><button>Read</button> <a download href="/report.txt">Download local report</a></main>',
      );
    if (pathname === '/report.txt') {
      downloads++;
      await Bun.sleep(350);
      return new Response('Twelve bytes', {
        headers: { 'content-type': 'text/plain;charset=utf-8' },
      });
    }
    if (pathname === '/choose' || pathname === '/many')
      return html(`<title>File</title><main><label>Choose report<input type="file" ${pathname === '/many' ? 'multiple' : ''} data-testid="upload" accept=".txt"></label><output></output></main>
      <script>document.querySelector('input').onchange=async e=>{
        const f=await Promise.all(Array.from(e.target.files,x=>x.text()));const r=await fetch('/picked',{method:'POST',body:f.join('|')});
        document.querySelector('output').textContent=await r.text()
      }</script>`);
    if (pathname === '/picked' && req.method === 'POST') {
      uploads.push(await req.text());
      return new Response('Sample received');
    }
    if (pathname === '/gestures')
      return new Response(
        `<!doctype html><title>Gestures</title>
    <style>body{margin:0;touch-action:none}main{height:180vh}button{position:fixed;right:10px;top:10px}</style><main>Touch ends 0</main><button>Tap me</button><output></output>
    <script>
    let taps=0;
    document.querySelector('button').addEventListener('touchend',()=>document.querySelector('output').textContent=++taps===1?'Button tapped once':'Unexpected');
    const main=document.querySelector('main');let ends=0,starts=0,moved=false,swiped=false,first=0,moves=0;
    main.addEventListener('mousemove',event=>{
      if(starts||event.buttons)return;
      if(!first)first=performance.now();
      if(++moves>=4&&performance.now()-first>=135)moved=true
    });
    main.addEventListener('touchstart',()=>{starts++});
    main.addEventListener('touchmove',()=>{if(starts===2){scrollTo(0,30);swiped=scrollY===30}});
    main.addEventListener('touchend',()=>{ends++;main.textContent='Touch ends '+ends+' starts '+starts+' moved '+moved+' swiped '+swiped;});
    </script>`,
        { headers: { 'content-type': 'text/html;charset=utf-8' } },
      );
    if (pathname === '/first' || pathname === '/second')
      return new Response(
        '<!doctype html><title>Compare</title><main><p>Common</p><p>' +
          (pathname === '/first' ? 'Earlier' : 'Later') +
          '</p></main>',
        { headers: { 'content-type': 'text/html;charset=utf-8' } },
      );
    if (pathname === '/terms')
      return new Response(
        '<!doctype html><title>Conditions</title><main>Fare 028<button>Other</button><input value="fixture-private"></main>',
        { headers: { 'content-type': 'text/html;charset=utf-8' } },
      );
    if (pathname === '/form')
      return new Response(form, { headers: { 'Content-Type': 'text/html;charset=utf-8' } });
    if (pathname === '/effect' && req.method === 'POST') {
      effects.push(await req.text());
      console.log('form submit', effects.length);
      await Bun.sleep(350);
      return new Response('Receipt 024');
    }
    if (pathname === '/print-change')
      return new Response(
        `<!doctype html><title>Print test</title>
 <main>Transient DOM test</main><script>
 let field;
 addEventListener("beforeprint",()=>{
   field=document.createElement("input");field.autocomplete="one-time-code";field.value="temporary-fixture-only";
   document.body.appendChild(field);navigator.sendBeacon("/changed");
 });
 addEventListener("afterprint",()=>field.remove());
 </script>`,
        { headers: { 'content-type': 'text/html;charset=utf-8' } },
      );
    if (pathname === '/changed' && req.method === 'POST') {
      printChanges++;
      return new Response(null, { status: 204 });
    }
    if (pathname === '/results') return Response.json({ effects, results, calls: [...calls] });
    if (pathname !== '/v1/chat/completions' || req.method !== 'POST')
      return new Response(null, { status: 404 });
    const body = (await req.json()) as {
      messages: { role: string; content: unknown }[];
      tools?: unknown[];
    };
    const reply = (delta: unknown, reason = 'stop') => {
      const frame = (delta: unknown, finishReason: string | null) =>
        'data: ' +
        JSON.stringify({
          id: 'parity-fixture',
          model: 'fixture',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        }) +
        '\n\n';
      return new Response(frame(delta, null) + frame({}, reason) + 'data: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      });
    };
    if (!body.tools?.length) return reply({ content: 'Browser fixture' });
    const user = body.messages
      .filter((m) => m.role === 'user' && JSON.stringify(m.content).includes('KITE_'))
      .at(-1);
    const key =
      /KITE_(BATCH|FORM|STALE|STOP|RESUME|OUTPUT|PROTECTED|GESTURE|COMPARE|CHILD|SCREEN|RECEIVE|SHARE|CANCELFILE|TYPED|PROMPT|BLOB|FLOW|LONG|CLOSE|WINDOW|KEEP|FREEZEGUARD|NESTED|SITE|DECLINE|MULTI)/.exec(
        JSON.stringify(user),
      )?.[1];
    if (!key) {
      console.log(
        'unrecognized message roles',
        body.messages.map((m) => m.role),
      );
      return reply({ content: 'unrecognized test step' });
    }
    const followup = key === 'SITE' && calls.has('SITE') && !calls.has('SITEEND');
    if (followup) {
      results.PENDING = String(body.messages.filter((m) => m.role === 'tool').at(-1)?.content);
      if (!results.PENDING.includes('"status":"pending"')) {
        console.log('SITE first receipt', results.PENDING.slice(0, 350));
        return reply({ content: 'DONE_SITE' });
      }
      calls.add('SITEEND');
    }
    if (calls.has(key) && !followup) {
      results[key] = String(body.messages.filter((m) => m.role === 'tool').at(-1)?.content);
      console.log(key, 'receipt', results[key]!.slice(0, 580));
      return reply({ content: 'DONE_' + key });
    }
    calls.add(key);
    return reply(
      {
        tool_calls: [
          {
            index: 0,
            id: 'parity-' + (followup ? 'SITEEND' : key),
            type: 'function',
            function: {
              name: 'browser_execute',
              arguments: JSON.stringify({
                code: program(followup ? 'SITEEND' : key, origin),
                description: '核对本地交通表单',
              }),
            },
          },
        ],
      },
      'tool_calls',
    );
  },
});
try {
  const config = ownedUserConfiguration(root);
  writeFileSync(
    config.path,
    JSON.stringify(localModelConfiguration(server.url.origin + '/v1', { id: 'fixture' })),
    { flag: 'wx' },
  );
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, 'native-browser-parity-driver.fixture.ts')],
    outdir: root,
    target: 'node',
    format: 'esm',
    external: ['playwright'],
    naming: 'driver.mjs',
  });
  if (!built.success) throw new AggregateError(built.logs);
  const child = Bun.spawn(
    ['node', join(root, 'driver.mjs'), root, app, electron, server.url.origin],
    { env: { ...process.env, ...config.homeEnvironment }, stdout: 'inherit', stderr: 'inherit' },
  );
  assert.equal(await child.exited, 0, 'window acceptance failed');
  assert.deepEqual(effects, ['["Hangzhou",true,"walk"]']);
  assert.deepEqual(posted, ['Amber', 'Jade']);
  assert.equal(printChanges, 1);
  assert.equal(downloads, 1);
  assert.deepEqual(uploads, ['Approved sample 071', 'Approved sample 071|Another sample 072']);
} finally {
  server.stop(true);
}

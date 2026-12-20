import assert from 'node:assert/strict';
import { runNativeBrowserFixture } from './native-browser-background-runner.fixture';

// All interactions stay inside this fixture. The browser has no access to
// provider configuration, and the model sees only the public tool result.
const page = `<!doctype html><html lang="zh"><meta charset="utf-8">
<title>江南周末 · 路线查询</title>
<style>
body { font:18px system-ui; background:#eff3ed; color:#12443e; padding:5% }
form { background:white; padding:32px; border-radius:18px }
input,button { font:inherit; padding:12px; border:1px solid #afc5be; border-radius:8px }
button { color:white; background:#116559 }
</style>
<h1>江南周末</h1>
<form>
  <label>目的地 <input id="city" autocomplete="off"></label>
  <label><input type="checkbox" id="morning">上午</label>
  <select id="travel" aria-label="方式"><option value="bike">骑行</option><option value="walk">步行</option></select>
  <button>查询路线</button>
  <p role="status" id="receipt">请选择目的地</p>
</form>
<script>
const form=document.querySelector('form'), city=document.querySelector('#city'), receipt=document.querySelector('#receipt');
if(location.pathname==='/nav-race'){
  form.outerHTML='<button id="navigate" onclick="window.kiteRecoveryClicks=(window.kiteRecoveryClicks||0)+1">打开结果页</button>';
}
if(location.pathname==='/nav-result') form.outerHTML='<p>这是同源新文档的导航结果</p>';
if(location.pathname==='/ambiguous') form.append(document.querySelector("button").cloneNode(true));
form.addEventListener('submit',async e=>{
  e.preventDefault();
  if(location.pathname==='/query'&&(!document.querySelector('#morning').checked||document.querySelector('#travel').value!=='walk')){
    receipt.textContent='选项错误';
    return;
  }
  receipt.textContent='正在查询';
  const res=await fetch('/effect',{method:'POST',body:city.value});
  receipt.textContent=await res.text();
});
</script></html>`;

if (import.meta.main)
  await runNativeBrowserFixture({
    page,
    navigationOnly: process.argv.includes('--navigation-only'),
    async model({ origin, messages, call, requests, response, later }) {
      const start = messages
        .map((row) => row.role === 'user' && String(row.content).includes('SCRIPT_'))
        .lastIndexOf(true);
      assert.ok(start >= 0, 'missing_script_scenario');
      const task = String(messages[start]!.content);
      const results = messages.slice(start).filter((row) => row.role === 'tool');
      const latest = String(results.at(-1)?.content ?? '');
      const script = (description: string, code: string) => {
        requests.push(description);
        return call(messages.filter((m) => m.role === 'tool').length + 1, 'browser_execute', {
          code,
          description,
        });
      };
      const end = (content: string) => response({ content }, 'stop');
      const address = (path: string) => JSON.stringify(origin + path);
      if (task.includes('SCRIPT_FORM')) {
        if (!results.length)
          return script(
            '核对杭州路线',
            `
const tab=await browser.open(${address('/query')});
await tab.getByRole("textbox",{name:"目的地"}).fill("杭州");
const morning=tab.getByRole('checkbox',{name:'上午'});
await morning.check();
await morning.uncheck();
await morning.check();
await tab.getByRole('combobox',{name:'方式'}).selectOption('walk');
await tab.getByRole("button",{name:"查询路线"}).hover();
await tab.getByRole("button",{name:"查询路线"}).click();
const line=await tab.waitForText("查询成功",10000);
if(!line.includes("杭州")) throw Error("wrong receipt");
const image=await tab.screenshot();
if(!image.imageRef) throw Error('missing image receipt');
return await browser.finish({result:line});`,
          );
        assert.equal(results.length, 1);
        assert.match(latest, /查询成功 · 杭州 · 西湖环线/);
        const receipt = JSON.parse(latest);
        assert.equal(receipt.content_refs?.length, 1);
        assert.equal(receipt.content_refs[0]?.artifact?.mediaType, 'image/png');
        assert.equal(receipt.value, '查询成功 · 杭州 · 西湖环线');
        assert.equal(receipt.released, true);
        assert.ok(
          !latest.includes('operations') &&
            !latest.includes('browserId') &&
            !latest.includes('elements'),
        );
        requests.push('before-final');
        await later;
        requests.push('final');
        return end('杭州路线已核实。');
      }
      if (task.includes('SCRIPT_TABS')) {
        if (!results.length)
          return script(
            '重新选中行程并打开第二页',
            `
var original = (await browser.tabs.list()).filter(t=>t.url===${address('/query')});
if(original.length!==1) throw Error("no unique original");
var first = await browser.tabs.select(original[0].id);
var saved = await first.waitForText('查询成功');
var park = await browser.tabs.new(${address('/park')});
if(!(await park.snapshot()).snapshot.includes('[collapsed]'))throw Error('missing collapsed state');
await park.getByRole('button',{name:'查看路线'}).click();
if(!(await park.snapshot()).snapshot.includes('[expanded]'))throw Error('missing expanded state');
var stops = await park.getByRole('listitem').allTextContents();
console.log(stops.at(-1));`,
          );
        if (results.length === 1) {
          assert.match(latest, /雷峰夕照/);
          assert.equal(JSON.parse(latest).released, false);
          return script(
            '切回原页核对结果',
            `
const park = (await browser.tabs.list()).find(tab=>tab.url===${address('/park')});
if(!park)throw Error("missing second tab");
var known = (await browser.pages()).find(tab=>tab.id===first.id);
if(!(await known.snapshot()).snapshot.includes('杭州')) throw Error("stale page");
var back = await browser.open(${address('/query')});
if (back.id!==first.id || saved!==await back.waitForText('查询成功')) throw Error("wrong document");
await browser.finish({result:[saved,stops.at(-1),(await browser.tabs.list()).length]});`,
          );
        }
        assert.equal(results.length, 2);
        const { value, released } = JSON.parse(latest);
        assert.ok(
          released && value[0].includes('杭州') && value[1].includes('雷峰夕照') && value[2] === 2,
        );
        return end('已核对两个标签。');
      }
      if (task.includes('SCRIPT_AMBIGUOUS')) {
        if (!results.length)
          return script(
            '检查重名按钮',
            `
var conflict = await browser.open(${address('/ambiguous')});
try { await conflict.getByRole("button",{name:"查询路线"}).click(); } catch {}
await conflict.press("Enter");`,
          );
        if (results.length === 1) {
          assert.match(latest, /browser_locator_ambiguous/);
          return script(
            '重新读取且不提交',
            `
var counts=await conflict.getByRole("button",{name:"查询路线"}).allTextContents();
await browser.finish({result:counts.length});`,
          );
        }
        assert.equal(results.length, 2);
        assert.deepEqual(JSON.parse(latest), { value: 2, released: true });
        return end('目标重名，未提交。');
      }
      if (task.includes('SCRIPT_NAV_RECOVERY')) {
        if (!results.length)
          return script(
            '打开并检查同源结果',
            `
const tab=await browser.open(${address('/nav-race')});
await tab.getByRole("button",{name:"打开结果页"}).click();
const observed=await tab.snapshot();
if(!observed.snapshot.includes("这是同源新文档的导航结果") || observed.snapshot.includes("打开结果页"))
  throw Error("wrong navigation observation");
return await browser.finish({result:"新文档已核实"});`,
          );
        assert.equal(results.length, 1);
        assert.deepEqual(JSON.parse(latest), {
          value: '新文档已核实',
          confirmedInputs: ['click'],
          released: true,
        });
        return end('新文档结果已核实。');
      }
      if (task.includes('SCRIPT_STOP')) {
        assert.equal(results.length, 0);
        return script(
          '等待路线结果',
          `
var pending = await browser.open(${address('/pending')});
await pending.waitForText('可以执行',10000);
await pending.getByRole("button",{name:"查询路线"}).click();`,
        );
      }
      throw Error('unknown_script_scenario');
    },
  });

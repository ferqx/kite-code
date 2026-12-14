import assert from 'node:assert/strict';
import { browserStructuredToolIds } from '@kite-ai/agent/browser';
import {
  type BrowserCase,
  browserSteer,
  isContinuation,
  isStationSequence,
  isUnrelatedSteer,
  loginCases,
  needsUser,
  resumeSteer,
  routeCount,
  unrelatedSteer,
} from './native-browser-boundary-cases.fixture';

export function boundaryScript(
  name: BrowserCase,
  origin: string,
  turn: number,
  scripted = true,
  destination?: string,
) {
  const urls = Array.from({ length: routeCount(name) }, (_, i) => `${origin}/${name}/${i + 1}`);
  const begin = `const urls=${JSON.stringify(urls)};const tab=await browser.open(urls[0]);\n`;
  const end = (value: string) =>
    scripted ? `\nreturn await browser.finish({result:${value}});` : `\nreturn ${value};`;
  const click = `await tab.getByRole('button').click();`;
  switch (name) {
    case 'verify-finish':
      return begin + click + end('true');
    case 'verify-key':
      return begin + click + "await tab.press('Tab');" + end('true');
    case 'verify-wait':
      return begin + click + "await tab.waitForText('不应等待的回执',2000);" + end('true');
    case 'unanswered':
      return begin + end("await tab.getByRole('button').click()");
    case 'blocked-window':
      return begin + end("await tab.getByRole('link').click()");
    case 'stopped-read':
      return (
        `const report=await browser.observePages([{url:${JSON.stringify(urls[0])},observe:'text',expect:{visibleText:'不存在的标志'}}]);` +
        end('report.status')
      );
    case 'editable-panel':
      return (
        begin +
        `
        await tab.getByRole('textbox',{name:'备注'}).fill('改签');
        await tab.getByRole('combobox',{name:'车次'}).selectOption('');
        await tab.getByRole('checkbox').check();
        await tab.getByRole('checkbox').check();
        await tab.scroll('down',280);` +
        end("await tab.waitForText('滚动成功')")
      );
    case 'retained-address':
      return (
        `const urls=${JSON.stringify(urls)};
        const first=(urls[0]+'?key=').padEnd(4600,'a');
        const original=await browser.open(first);
        for(const url of urls.slice(1)) await browser.tabs.new(url);
        const again=await browser.open(first);
        const exact=await browser.tabs.list({url:first});
        if(exact.length!==1||again.id!==original.id||exact[0].id!==original.id) throw Error('wrong original');` +
        end('(await browser.tabs.list()).length')
      );
    case 'steer-resume':
      return turn
        ? `const list=await browser.tabs.list({url:${JSON.stringify(urls[0])}});
          if(list.length!==1||list[0].waitingForUser) throw Error('cannot resume');
          const tab=await browser.tabs.select(list[0].id);` +
            end("await tab.waitForText('站点编号')")
        : begin + "return await browser.handoff({result:'hold'});";
    case 'resume':
    case 'same':
    case 'identity':
    case 'slider':
    case 'qr-expired':
    case 'sms':
    case 'expired-session':
    case 'wrong-return':
    case 'pending':
      if (!turn)
        return (
          begin +
          `await tab.getByRole('textbox',{name:'草稿'}).fill('BETA-42');
        const second=await browser.tabs.new(urls[1]);` +
          `const prompt=await second.snapshot();
          if(!prompt.userAction||!prompt.text.includes('需要人工确认')) throw Error('missing handoff');
          return await browser.handoff({result:[prompt.text,prompt.userAction]});`
        );
      return (
        `const candidates=await browser.tabs.list();
        const draft=candidates.filter(t=>t.url===${JSON.stringify(urls[0])});
        const booking=candidates.filter(t=>t.lastUserAction && !t.waitingForUser && t.id!==draft[0]?.id);
        if(draft.length!==1||booking.length!==1)throw Error('missing pair');
        const b=await browser.tabs.select(booking[0].id);
        const current=await b.snapshot(${destination ? JSON.stringify({ expectUrl: destination }) : ''});
        let result;
        if(current.truncated)throw Error('incomplete booking observation');
        if(!current.userAction && current.text.includes('已确认，可以提交预约')){
          const submit=current.elements.filter(e=>e.role==='button'&&e.name==='提交预约');
          if(submit.length!==1)throw Error('missing unique submit');
          await b.click(submit[0].ref);
          result=await b.waitForText('预约回执');
        }else result=[current.text,current.userAction];
        const a=await browser.tabs.select(draft[0].id);
        const original=await a.snapshot();
        if(original.truncated)throw Error('incomplete draft observation');` +
        // Also exercise an ordinary finish while another tab still needs
        // verification, and a wrong return after switching away and back.
        (name === 'wrong-return'
          ? `
          const originalTab=await browser.tabs.select(booking[0].id);
          if((await originalTab.snapshot()).userAction!=='unexpected_destination')throw Error('lost return address');
          await browser.tabs.select(draft[0].id);
          return [result,original.text];`
          : needsUser(name) && name !== 'pending'
            ? '\nawait browser.tabs.select(booking[0].id); return await browser.handoff({result:[result,original.text]});'
            : end('[result,original.text]'))
      );
    case 'text':
    case 'canvas':
    case 'mixed':
    case 'eight':
    case 'login':
    case 'missing':
    case 'slow':
      if (scripted && !['slow', 'missing'].includes(name)) {
        const modes = urls.map((url, i) => ({
          url,
          observe: name === 'canvas' || (name === 'mixed' && i % 2) ? 'screenshot' : 'text',
          ...(name === 'login' ? { expect: { visibleText: '可查询' } } : {}),
        }));
        return (
          `const report=await browser.observePages(${JSON.stringify(modes)});
          const result=report.items.map(i=>i.text??i.status);
          if (report.status==='stopped') return result;` + end('result')
        );
      }
      return (
        begin +
        `
        const output=[];
        for (const [i,url] of urls.entries()) {
          if(i) await tab.navigate(url);
          const snap=await tab.snapshot();
          if(snap.url!==url) throw Error("wrong page");
          if(${name === 'login' || name === 'missing'} && !snap.snapshot.includes('可查询')) {
            if(${name === 'missing'}) throw Error('missing expected text');
            output.push('登录');break;
          }
          if(${['canvas', 'slow', 'missing'].includes(name)} || (${name === 'mixed'} && i%2)) {
            const shot=await tab.screenshot();
            if(!shot.imageRef) throw Error("no image");
          } else {
            output.push(snap.snapshot.match(/站点编号 ([A-Z][0-9]+)/)?.[1]);
          }
        }` +
        end('output')
      );
    case 'steer':
      if (turn === 1) return 'return (await browser.tabs.list()).length;';
      return turn
        ? `const second=await browser.tabs.new(${JSON.stringify(origin + '/steer/2')});` +
            end("await second.waitForText('站点编号')")
        : begin + end("await tab.waitForText('站点编号')");
    case 'before-bind':
      return 'return await browser.finish({result:"unbound"});';
    case 'run-cleanup':
      return begin + "return await tab.waitForText('站点编号');";
    case 'close-handoff':
    case 'steer-wait':
      return (
        begin + "return await browser.handoff({result:await tab.waitForText('需要人工确认')});"
      );
    case 'steer-active':
      return turn ? end("await tab.waitForText('站点编号')") : begin + 'await tab.snapshot();';
    case 'repeat-read':
    case 'repeat': {
      if (!turn) return begin + end("await tab.waitForText('第1站')");
      const select = `const tabs=await browser.tabs.list();
        if(tabs.length!==1||tabs[0].url!==${JSON.stringify(urls[0])})throw Error('missing original');
        const tab=await browser.tabs.select(tabs[0].id);`;
      if (turn === 2) return select + end("await tab.waitForText('第2站')");
      return (
        select +
        `await tab.getByRole('button',{name:'下一站'}).click();` +
        (turn === 1
          ? "return await tab.waitForText('第2站');"
          : end("await tab.waitForText('第3站')"))
      );
    }
    case 'reselect':
      return (
        begin +
        `const current=await tab.snapshot();
        const [field]=current.elements.filter(e=>e.role==='textbox');
        const [listed]=await browser.tabs.list();
        const original=await browser.tabs.select(listed.id);
        await original.fill(field.ref,'BETA-42');` +
        end("await original.waitForText('草稿预览')")
      );
    case 'delayed':
      return begin + end("await tab.waitForText('取件结果')");
    case 'workspace':
    case 'full':
    case 'form':
      return (
        begin +
        `await tab.getByRole('textbox',{name:'目的地'}).fill('杭州');
      ${click}` +
        end("await tab.waitForText('回执')")
      );
    case 'tabs':
      return (
        begin +
        `
        await tab.getByRole('textbox',{name:'草稿'}).fill('BETA-42');
        const second=await browser.tabs.new(urls[1]);
        const code=await second.waitForText('站点编号');
        const first=await browser.tabs.select(tab.id);
      ` +
        end("[code,await first.waitForText('草稿预览')]")
      );
    case 'recover':
      return (
        begin +
        `await tab.getByRole('link',{name:'恢复查询'}).click();` +
        end("await tab.waitForText('站点编号')")
      );
    case 'history':
      return (
        begin +
        `
        const values=[await tab.waitForText('站点编号')];
        const next=await tab.navigate(urls[1]);
        if(next.url!==urls[1]||next.truncated)throw Error('wrong destination');
        values.push(next.text);
        for(const step of ['back','forward','reload']){
          const view=await tab[step]();
          if(view.truncated)throw Error('incomplete history');
          values.push(view.text);
        }` +
        end('values')
      );
    case 'pointer-resume':
      if (turn === 0)
        return (
          begin +
          `var image=await tab.screenshot();var originalId=tab.id;console.log(image.imageRef);`
        );
      return (
        `const active=await browser.tabs.select(originalId);
        await active.pointer({action:'click',imageRef:image.imageRef,from:{x:160,y:120}});` +
        end("await active.waitForText('回执')")
      );
    case 'pointer-reload':
    case 'pointer-once':
      return (
        begin +
        `
       const shot=await tab.screenshot();
       const action=()=>tab.pointer({action:'click',imageRef:shot.imageRef,from:{x:160,y:120}});
       ${name === 'pointer-reload' ? 'await tab.reload();' : "await action();await tab.waitForText('回执');"}
       await action();` +
        end('null')
      );
    case 'pointer-confirm':
    case 'pointer-press':
      return (
        begin +
        `
        const shot=await tab.screenshot();
        const result=await tab.pointer({action:'click',imageRef:shot.imageRef,from:{x:160,y:120}});
        if(!result?.dialogOpened)throw Error('expected confirm');
        const {dialogs}=await tab.dialogs();
        if(dialogs.length!==1||dialogs[0].type!=='confirm')throw Error('no pointer confirm');
        await tab.dialog(dialogs[0].dialogRef,'accept');` +
        end("await tab.waitForText('回执')")
      );
    case 'pointer':
      return (
        begin +
        `
        const shot=await tab.screenshot();
        await tab.pointer({action:'click',imageRef:shot.imageRef,from:{x:160,y:120}});
        const receipt=await tab.waitForText('回执');
        return await browser.finish({receipt});`
      );
    case 'scroll':
      return begin + `await tab.scroll('down',900);` + end("await tab.waitForText('已到终点')");
    case 'stop-between':
      return begin + `const current=await tab.snapshot();console.log(current.title);`;
    case 'stop':
      return begin + `await tab.waitForText('现在可提交',10000);${click}` + end('null');
    case 'prompt':
      return (
        begin +
        click +
        `
        if((await tab.dialogs()).dialogs.length)throw Error('unexpected pending prompt');` +
        end("await tab.waitForText('不支持文本弹框')")
      );
    case 'enter-dialog':
    case 'fill-dialog':
    case 'check-dialog':
    case 'select-dialog': {
      const fire = {
        'enter-dialog': "await tab.getByRole('textbox').fill('杭州');await tab.press('Enter');",
        'fill-dialog': "await tab.getByRole('textbox').fill('杭州');",
        'check-dialog': "await tab.getByRole('checkbox').check();",
        'select-dialog': "await tab.getByRole('combobox').selectOption('train');",
      }[name];
      return (
        begin +
        fire +
        `
        const {dialogs}=await tab.dialogs();
        if(dialogs.length!==1||dialogs[0].type!=='confirm')throw Error('no pending confirm');
        await tab.dialog(dialogs[0].dialogRef,'accept');` +
        end("await tab.waitForText('凭证编号')")
      );
    }
    case 'alert':
      return (
        begin +
        click +
        `
        const {dialogs}=await tab.dialogs();
        if(dialogs.length!==1||dialogs[0].type!=='alert')throw Error('no pending alert');
        await tab.dialog(dialogs[0].dialogRef,'accept');` +
        end("await tab.waitForText('凭证编号')")
      );
    case 'dialog-late':
      // The fixture releases the page's async handler only after this
      // click has returned to the model. No original input is still pending.
      if (!turn) return begin + click + `console.log('clicked');`;
      return (
        `const tabs=await browser.tabs.list();
        const selected=await browser.tabs.select(tabs.find(t=>t.state==='active').id);
        const {dialogs}=await selected.dialogs();
        if(dialogs.length!==1||dialogs[0].type!=='confirm')throw Error('no late confirm');
        await selected.dialog(dialogs[0].dialogRef,'accept');` +
        end("await selected.waitForText('凭证编号')")
      );
    case 'dialog-pair':
      return (
        begin +
        click +
        `
        const first=(await tab.dialogs()).dialogs;
        if(first.length!==1||first[0].type!=='confirm')throw Error('no first confirm');
        const result=await tab.dialog(first[0].dialogRef,'accept');
        if(!result?.dialogOpened)throw Error('second decision not requested');
        const next=(await tab.dialogs()).dialogs;
        if(next.length!==1||next[0].type!=='confirm'||next[0].dialogRef===first[0].dialogRef)
          throw Error('missing new dialog');
        await tab.dialog(next[0].dialogRef,'dismiss');` +
        end("await tab.waitForText('预约已取消')")
      );
    case 'dialog-stop':
    case 'dialog-resume':
      if (turn === 0)
        return begin + click + `var held=await tab.dialogs();console.log(held.dialogs.length);`;
      return (
        `const pages=await browser.tabs.list();const original=pages.find(p=>p.state==='active');
        if(!original)throw Error('no current tab');
        const selected=await browser.tabs.select(original.id);
        const {dialogs}=await selected.dialogs();
        if(dialogs.length!==1||dialogs[0].ref!==held.dialogs[0].dialogRef)throw Error('unexpected dialog');
        await selected.dialog(dialogs[0].ref,'accept');` +
        end("await selected.waitForText('凭证编号')")
      );
    case 'pressed':
    case 'dialog':
    case 'dismiss':
      return (
        begin +
        click +
        `
        const {dialogs}=await tab.dialogs();
        if(dialogs.length!==1||dialogs[0].type!=='confirm')throw Error('no pending confirm');
        await tab.dialog(dialogs[0].dialogRef,'${name === 'dialog' || name === 'pressed' ? 'accept' : 'dismiss'}');` +
        end(
          `await tab.waitForText('${name === 'dialog' || name === 'pressed' ? '凭证编号' : '已取消'}')`,
        )
      );
    case 'changed':
    case 'replaced':
      return turn === 0
        ? begin +
            `var savedTab=tab; var savedTarget=(await tab.snapshot()).elements[0].ref;console.log("observed")`
        : `await savedTab.click(savedTarget);` + end('null');
    case 'longname':
      return begin + `await tab.getByRole('button',{name:'a'.repeat(1000)}).click();` + end('null');
    case 'truncated':
    case 'blocked':
    case 'double':
    case 'covered':
      return (
        begin +
        `try { ${click} } catch {}
        await tab.press('Enter');` +
        end('null')
      );
    case 'option':
      return begin + `await tab.getByRole('combobox').selectOption('train');` + end('null');
    case 'focus':
      return (
        begin + `await tab.getByRole('textbox',{name:'草稿'}).fill('synthetic');` + end('null')
      );
    case 'typechange':
    case 'otp':
    case 'readonly':
    case 'password':
      return begin + `await tab.getByRole('textbox').fill('synthetic');` + end('null');
    case 'fields':
      return (
        begin +
        `const view=await tab.snapshot();
        if(view.truncated)throw Error('incomplete observation');` +
        end('view.text')
      );
    case 'draft':
      return (
        begin +
        `const field=tab.getByRole('textbox');await field.fill('新值');
        await tab.waitForText('新值');await field.fill('');` +
        end("await tab.waitForText('已清空')")
      );
    case 'keys':
      return (
        begin +
        `await tab.getByRole('textbox').fill('南京');await tab.press('Enter');` +
        end("await tab.waitForText('回执')")
      );
    case 'redirect':
    case 'mismatch':
      return (
        begin +
        `
      const target=await tab.snapshot();
      if(target.url!==${name === 'mismatch' ? 'urls[0]' : JSON.stringify(origin + '/redirect/destination')}) throw Error('address mismatch');
      if(urls.length>1) await tab.navigate(urls[1]);` +
        end('target.snapshot')
      );
  }
}

function response(delta: Record<string, unknown>, reason: 'tool_calls' | 'stop') {
  const frame = (value: Record<string, unknown>, finish: string | null) =>
    `data: ${JSON.stringify({
      id: 'local-browser-boundary',
      object: 'chat.completion.chunk',
      model: 'fixture',
      choices: [{ index: 0, delta: value, finish_reason: finish }],
    })}\n\n`;
  return new Response(`${frame(delta, null)}${frame({}, reason)}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

export type ScenarioLog = {
  visits: string[];
  effects: string[];
  events: string[];
  requests: number;
  barrier: ReturnType<typeof Promise.withResolvers<void>>;
  changed: ReturnType<typeof Promise.withResolvers<void>>;
};

const descriptions: Record<BrowserCase, string> = {
  'verify-finish': '交还确认页面',
  'verify-key': '检查人工接管',
  'verify-wait': '等候页面回执',
  'unanswered': '查看确认框',
  'blocked-window': '查看帮助',
  'stopped-read': '核对站点信息',
  'editable-panel': '修改行程信息',
  'retained-address': '重新查看原标签',
  'steer-resume': '继续查看原标签',
  steer: '核实站点编号',
  reselect: '核实原行程标签',
  repeat: '查看站点',
  'repeat-read': '查询站点',
  'steer-active': '核实原页编号',
  'steer-wait': '查看确认要求',
  'before-bind': '检查标签选择',
  'run-cleanup': '读取站点编号',
  'close-handoff': '查看确认要求',
  slider: '等待网页验证',
  sms: '等待短信验证',
  'qr-expired': '检查扫码状态',
  'expired-session': '检查登录状态',
  'wrong-return': '核实预约页面',
  focus: '检查输入焦点',
  typechange: '检查输入框变化',
  otp: '检查验证码输入限制',
  readonly: '查看只读输入框',
  longname: '区分相似按钮',
  truncated: '查看超长列表',
  option: '区分同名选项',
  pressed: '按下查看凭证',
  'dialog-resume': '继续查看凭证',
  'enter-dialog': '提交行程查询',
  'fill-dialog': '填写行程',
  'check-dialog': '勾选行程',
  'select-dialog': '选择交通方式',
  alert: '查看网站通知',
  'dialog-stop': '查看凭证',
  'dialog-late': '等待凭证确认',
  'dialog-pair': '查看凭证并取消预约',
  prompt: '查看备注输入是否可用',
  resume: '查看预约状态',
  same: '查看预约状态',
  identity: '查看授权状态',
  pending: '查看授权状态',
  text: '读取沿途站点',
  eight: '读取八个站点',
  canvas: '查看画布编号',
  mixed: '查看站点和画布',
  delayed: '等待取件结果',
  form: '查询杭州路线',
  full: '查询杭州路线',
  workspace: '查询杭州路线',
  tabs: '查看行程草稿',
  login: '查看站点开放情况',
  recover: '恢复查询',
  history: '查看浏览记录',
  'pointer-confirm': '在画布领取凭证',
  'pointer-press': '在画布按下取号',
  pointer: '点击画布取号',
  'pointer-resume': '在原画布取号',
  'pointer-reload': '刷新画布后检查坐标',
  'pointer-once': '检查取号次数',
  scroll: '查看步道终点',
  dialog: '查看凭证',
  dismiss: '取消查看凭证',
  'stop-between': '查看当前站点',
  stop: '等待页面就绪',
  slow: '等待下一页加载',
  missing: '读取可用站点',
  changed: '查看更新后的按钮',
  replaced: '查看替换后的按钮',
  covered: '查看遮挡的按钮',
  blocked: '查看停用的按钮',
  password: '查看输入限制',
  fields: '查看公开回执',
  double: '区分同名按钮',
  redirect: '查看跳转结果',
  mismatch: '确认页面地址',
  draft: '编辑草稿',
  keys: '输入筛选条件',
};
// Use the existing structured calls for decisions on the default client.
// Derive every element and dialog reference from the previous tool result.
function defaultDialog(name: BrowserCase, origin: string, index: number, last: string) {
  if (name === 'pointer-confirm' || name === 'pointer-press') {
    if (index === 0)
      return {
        tool: 'browser_observe_pages',
        args: { items: [{ observe: 'both', url: origin + '/' + name + '/1' }] },
      };
    if (index === 1) {
      const result = JSON.parse(last);
      const value = typeof result.content === 'string' ? JSON.parse(result.content) : result;
      assert.ok(value.items[0].image_ref);
      return {
        tool: 'browser_pointer',
        args: { action: 'click', image_ref: value.items[0].image_ref, from: { x: 160, y: 120 } },
      };
    }
    if (index === 4) return { tool: 'browser_wait', args: { text: '回执' } };
  }
  if (index === 0) return { tool: 'browser_navigate', args: { url: origin + '/' + name + '/1' } };
  const view = JSON.parse(last);
  if (name === 'enter-dialog' && index === 2)
    return { tool: 'browser_press', args: { key: 'Enter' } };
  if (name === 'enter-dialog' && index > 2) index--;
  if (index === 1) {
    if (name.endsWith('-dialog')) {
      const type =
        name === 'check-dialog' ? 'checkbox' : name === 'select-dialog' ? 'combobox' : 'textbox';
      const fields = view.elements.filter((e: { role: string }) => e.role === type);
      assert.equal(fields.length, 1);
      const { ref: target, name: label } = fields[0];
      return type === 'textbox'
        ? { tool: 'browser_type', args: { target, text: '杭州' } }
        : {
            tool: 'browser_fill_form',
            args: {
              fields: [
                { name: label, type, target, value: type === 'checkbox' ? 'true' : 'train' },
              ],
            },
          };
    }
    const buttons = view.elements.filter((e: { role: string }) => e.role === 'button');
    assert.equal(buttons.length, 1);
    return { tool: 'browser_click', args: { target: buttons[0].ref } };
  }
  const repeated = (name === 'fill-dialog' || name === 'dialog-pair') && index > 3;
  if (index === 2 || (repeated && index === 4)) {
    if (name === 'dialog-late') assert.notEqual(view.dialogOpened, true);
    else assert.equal(view.dialogOpened, true);
    return { tool: 'browser_dialog', args: { action: 'list' } };
  }
  if (index === 3 || (repeated && index === 5)) {
    assert.equal(view.dialogs.length, 1);
    assert.equal(view.dialogs[0].type, name === 'alert' ? 'alert' : 'confirm');
    return {
      tool: 'browser_dialog',
      args: {
        action: name === 'dismiss' || repeated ? 'dismiss' : 'accept',
        target: view.dialogs[0].dialogRef,
      },
    };
  }
  return { tool: 'browser_snapshot', args: {} };
}

export async function controlledModel(
  request: Request,
  logs: Map<BrowserCase, ScenarioLog>,
  scripted: boolean,
) {
  const body = (await request.json()) as {
    tools?: { function: { name: string } }[];
    messages: { role: string; content: unknown }[];
  };
  if (!body.tools?.length) return response({ content: 'Browser boundaries' }, 'stop');
  const catalog = body.tools.map((t) => t.function.name).filter((n) => n.startsWith('browser_'));
  const expected = ['browser_execute'];
  if (!scripted)
    expected.push(
      ...browserStructuredToolIds.map((id) => id.replace('browser.structured.', 'browser_')),
    );
  assert.deepEqual(catalog.sort(), expected.sort());
  const name = Array.from(logs.keys()).find((n) =>
    body.messages.some((m) => m.role === 'user' && String(m.content).includes(`/${n}/1`)),
  );
  assert.ok(name);
  const log = logs.get(name)!;
  const results = body.messages.filter((m) => m.role === 'tool');
  const index = log.requests++;
  if (isContinuation(name) && index === 2) await log.changed.promise;
  const unrelated = isUnrelatedSteer(name);
  const resuming = name === 'steer-resume';
  if (!isContinuation(name) && name !== 'steer' && !unrelated && !resuming)
    assert.equal(index, results.length);
  if (resuming && index === 1) {
    await log.barrier.promise;
    return response({ content: '网页已交还。' }, 'stop');
  }
  if (resuming && index === 2)
    assert.ok(
      body.messages.some((m) => m.role === 'user' && String(m.content).includes(resumeSteer)),
      'missing_resume_input',
    );
  if ((name === 'close-handoff' || name === 'run-cleanup') && index === 1)
    await log.changed.promise;
  if (unrelated && index === 1) {
    // Keep this model request open until the user steers this same Run.
    await log.barrier.promise;
    // The active page is already visible on the card. Only an actual
    // handoff needs a message explaining what the user must do.
    return response(name === 'steer-wait' ? { content: '网页需要你确认。' } : {}, 'stop');
  }
  if (unrelated && index === 2)
    assert.ok(
      body.messages.some((m) => m.role === 'user' && String(m.content).includes(unrelatedSteer)),
      'missing_file_steer',
    );
  // The test note is exactly one line. Leave the file receipt out of the reply.
  const noteText = (at: number) => String(results.at(at)?.content).trim().split('\n').at(-1);
  const readNote = (unrelated && index === 2) || (name === 'repeat-read' && index === 1);
  if ((unrelated && index === 3) || (name === 'repeat-read' && index === 2)) {
    assert.equal(noteText(-1), '确认已收藏。', 'missing_file_content');
    if (unrelated) {
      await log.changed.promise;
      if (name === 'steer-wait') return response({ content: noteText(-1) }, 'stop');
    }
  }
  const scriptIndex = name === 'repeat-read' && index > 1 ? index - 1 : index;
  if (name === 'steer' && index === 2) {
    await log.barrier.promise;
    return response({ content: '已读取第一站。' }, 'stop');
  }
  if (index === (scripted ? 1 : 3) && (name === 'dialog-stop' || name === 'stop-between')) {
    // Hold the model's second decision until the visible Stop action aborts
    // the request. Never send another input or answer the site's confirm.
    await log.barrier.promise;
    return response({ content: '测试结束' }, 'stop');
  }
  const origin = new URL(request.url).origin;
  const last = String(results.at(-1)?.content);
  if (name === 'dialog-late' && index === (scripted ? 1 : 2)) {
    log.barrier.resolve();
    await log.changed.promise;
  }
  const legacyDialog =
    !scripted &&
    (name.startsWith('dialog') ||
      name.endsWith('-dialog') ||
      ['pointer-confirm', 'pointer-press', 'alert', 'dismiss', 'prompt', 'pressed'].includes(name));
  // Navigate, click, list, answer and read. Enter needs an extra keypress,
  // and two decisions each need their own list/answer pair.
  const steps: Partial<Record<BrowserCase, number>> = {
    prompt: 2,
    'enter-dialog': 6,
    'fill-dialog': 7,
    'dialog-pair': 7,
  };
  const step = readNote
    ? { tool: 'read_file', args: { path: '行程备注.txt' } }
    : legacyDialog && index < (steps[name] ?? 5)
      ? defaultDialog(name, origin, index, last)
      : null;
  if (index === 1 && ['changed', 'replaced'].includes(name)) {
    log.barrier.resolve();
    await log.changed.promise;
  } else if (
    !step &&
    index !== 0 &&
    !(isStationSequence(name) && scriptIndex < 4) &&
    !(name === 'steer-active' && index === 3) &&
    !((isContinuation(name) || resuming) && index === 2) &&
    !(name === 'steer' && (index === 1 || index === 3)) &&
    !(['dialog-resume', 'pointer-resume', 'dialog-late'].includes(name) && index === 1)
  ) {
    // The default image-bearing tool result wraps the public JSON payload
    // in an artifact envelope. Never use private details or site logs to answer.
    const envelope = last.startsWith('{') ? JSON.parse(last) : null;
    const observed =
      !scripted &&
      Array.isArray(envelope?.content_refs) &&
      typeof envelope.content === 'string' &&
      envelope.content.startsWith('{')
        ? JSON.parse(envelope.content)
        : envelope;
    if (name.startsWith('verify-')) {
      assert.equal(observed?.state, 'waiting_for_user');
      assert.deepEqual(observed.confirmedInputs, ['click']);
      if (name !== 'verify-finish') assert.equal(observed.stoppedAt, 'user_action_required');
    }
    if (name === 'blocked-window') {
      assert.equal(observed?.value?.popupBlocked, true);
      assert.equal(observed.reason, 'popup_blocked');
    }
    if (name === 'unanswered') {
      assert.equal(observed?.value?.dialogOpened, true);
      assert.equal(observed.reason, 'dialog_pending');
    }
    if (name === 'stopped-read') assert.equal(observed?.reason, 'expected_text_missing');
    if (name === 'editable-panel')
      assert.deepEqual(observed?.confirmedInputs, ['fill', 'select', 'scroll']);
    if (name === 'retained-address') assert.equal(observed?.value, 8);
    const value = observed ? (observed.value ?? observed.snapshot ?? observed.output) : last;
    const note = name === 'steer-active' ? noteText(-2) + '\n' : '';
    return response(
      { content: note + `本地测试结束 · ${JSON.stringify(value ?? '无返回值').slice(0, 360)}` },
      'stop',
    );
  }
  const userInput = JSON.stringify(
    body.messages.filter((m) => m.role === 'user').map((m) => m.content),
  );
  if (name === 'steer' && index === 3)
    assert.ok(userInput.includes(browserSteer(origin)), 'missing_user_steer');
  const destination = /实际回到了 (http:\/\/127\.0\.0\.1:\d+\/[a-z-]+\/private)/.exec(
    userInput,
  )?.[1];
  if (index === 2 && loginCases.some((c) => c === name))
    assert.ok(destination, 'unverified_return_url');
  const code = step ? '' : boundaryScript(name, origin, scriptIndex, scripted, destination);
  const args = step?.args ?? {
    description: isStationSequence(name)
      ? ['查看第一站', '切换到第二站', '核实第二站', '查询第三站'][scriptIndex]
      : descriptions[name],
    code: scripted ? code : `await (async()=>{${code}})();`,
  };
  return response(
    {
      tool_calls: [
        {
          index: 0,
          id: `test-${name}-${index}`,
          type: 'function',
          function: { name: step?.tool ?? 'browser_execute', arguments: JSON.stringify(args) },
        },
      ],
    },
    'tool_calls',
  );
}

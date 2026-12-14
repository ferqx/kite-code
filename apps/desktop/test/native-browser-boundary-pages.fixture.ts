import { type BrowserCase, fieldMarker, tokens } from './native-browser-boundary-cases.fixture';

function page(title: string, body: string, script = '') {
  return new Response(
    `<!doctype html><html lang=zh><meta charset=utf-8><title>${title}</title>
  <style>
  body{margin:0;color:#193f3c;background:#f1f7f5;font:22px system-ui}
  main{margin:32px;padding:24px;background:white;border-radius:16px}
  h1{font-size:26px}input,button{font:inherit;padding:10px}
  button{background:#125644;color:white;border:0;border-radius:6px}
  </style><main><h1>${title}</h1>${body}<p id=receipt role=status></p></main>
  <script>
   const receipt=document.querySelector('#receipt');
   const mark=(value)=>fetch('event',{method:'POST',body:value});
   async function submitOnce(value) {
     const response=await fetch('effect',{method:'POST',body:value});
     receipt.textContent=await response.text();
   }
   ${script}
  </script></html>`,
    { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  );
}

export function boundaryPage(name: BrowserCase, path: string) {
  const index = Number(path);
  const id = tokens[index - 1];
  if (name === 'recover' && path === 'restored') return page('服务已恢复', '站点编号 R81');
  if ((name === 'redirect' || name === 'mismatch') && path === 'destination')
    return page('到达新站点', '站点编号 B52');
  if (!id || !Number.isInteger(index)) return new Response(null, { status: 404 });
  const title = `江南车站 · 第 ${index} 站`;
  switch (name) {
    case 'verify-finish':
    case 'verify-key':
    case 'verify-wait':
      return page(
        title,
        '<button>下一步</button>',
        `
        document.querySelector('button').onclick=()=>{
          receipt.textContent='需要人工确认';mark('required');
          document.addEventListener('keydown',()=>mark('unexpected-key'));
        };`,
      );
    case 'blocked-window':
      return page(
        title,
        '<a href="help" target="_blank">帮助</a>',
        "document.querySelector('a').onclick=()=>mark('link')",
      );
    case 'unanswered':
      return page(
        title,
        '<button>查看</button>',
        `
        document.querySelector('button').onclick=()=>mark(confirm('展开？')?'accepted':'dismissed');
      `,
      );
    case 'editable-panel':
      return page(
        title,
        `
        <div contenteditable="true" aria-label="备注">之前的内容</div>
        <select aria-label="车次"><option value="">无</option><option selected value="x">普快</option></select>
        <label><input type="checkbox" checked>原选项</label>
        <div id="panel" style="overflow:auto;height:90px">
          <div style="height:850px">行程单</div>
        </div>`,
        `
        document.querySelector('[contenteditable]').oninput=e=>mark('edit:'+e.target.textContent);
        document.querySelector('select').onchange=e=>mark('choice:'+e.target.value);
        document.querySelector('input').onchange=()=>mark('unexpected-checkbox');
        document.querySelector('#panel').onscroll=()=>{
          if(!receipt.textContent){receipt.textContent='滚动成功';mark('scrolled')}
        };
      `,
      );
    case 'canvas':
    case 'mixed':
      if (name === 'mixed' && index % 2) break;
      return page(
        title,
        '<canvas width=316 height=120></canvas>',
        `
        const ctx=document.querySelector('canvas').getContext('2d');
        ctx.fillStyle='#163b30';ctx.font='bold 72px monospace';
        ctx.fillText('${id}',16,82);`,
      );
    case 'login':
    case 'missing':
      if (index === 3)
        return page('请登录', '登录后可继续 <button onclick="submitOnce(1)">立即登录</button>');
      return page(title, `可查询 · 站点编号 ${id}`);
    case 'close-handoff':
    case 'steer-wait':
      return page('等待确认', '需要人工确认 <button onclick="submitOnce(1)">确认</button>');
    case 'repeat-read':
    case 'repeat':
      return page(
        '多次查询',
        '<button>下一站</button>',
        `let station=1;
        receipt.textContent='第1站';
        document.querySelector('button').onclick=async()=>{
          station++;
          await mark('station-'+station);
          setTimeout(()=>receipt.textContent='第'+station+'站',700);
        };`,
      );
    case 'delayed':
      return page(
        '等候取件',
        '正在查询',
        `setTimeout(()=>{receipt.textContent='取件结果 L96';mark('ready')}, 800)`,
      );
    case 'workspace':
    case 'full':
    case 'form':
      return page(
        '周末出行',
        '<form><label>目的地 <input></label> <button>查询路线</button></form>',
        `
        const field=document.querySelector('input'),send=document.querySelector('button');
        document.body.dataset.phases='empty:0';
        field.oninput=()=>{if(field.value==='杭州')document.body.dataset.phases+=',filled:0'};
        document.querySelector('form').onsubmit=async(event)=>{
          event.preventDefault();
          send.disabled=true;
          await submitOnce(field.value);
          document.body.dataset.phases+=',sent:1';
        }`,
      );
    case 'tabs':
    case 'reselect':
      if (index !== 1) break;
      return page(
        '编辑行程',
        '<label>草稿 <input></label> <button onclick="submitOnce(1)">提交</button>',
        `
        document.querySelector('input').oninput=event=>{
          receipt.textContent='草稿预览 '+event.target.value+' 校验编号 A46';
          mark('edited');
        }`,
      );
    case 'recover':
      return page(
        '站点暂不可用',
        '<a href="restored" onclick="navigator.sendBeacon(\'event\',\'link\')">恢复查询</a>',
      );
    case 'history':
      return page(
        title,
        `<span id="code">站点编号 ${id}</span>`,
        `
        const type=performance.getEntriesByType('navigation')[0].type;
        if(type==='reload')document.querySelector('#code').textContent='站点编号 Y73';
        addEventListener('pageshow',event=>mark(String(${index})+':'+(event.persisted?'back_forward':type)))`,
      );
    case 'pointer-confirm':
    case 'pointer-press':
      return page(
        '画布凭证',
        '<canvas style="position:absolute;inset:0" width=320 height=180></canvas>',
        `
        const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d');
        ctx.beginPath();ctx.arc(160,120,35,0,Math.PI*2);ctx.fillStyle='#3973d6';ctx.fill();
        const early=${name === 'pointer-press'};
        let accepted=false;
        const show=()=>{accepted=confirm('领取凭证？');mark(accepted?'accept':'dismiss');};
        canvas.onmousedown=()=>{mark('down');if(early)show()};
        canvas.onmouseup=()=>mark('up');
        canvas.onclick=e=>{
          mark('clicked');
          if(!early)show();
          if(accepted)submitOnce(Math.hypot(e.offsetX-160,e.offsetY-120)<35?'center':'outside');
        }`,
      );
    case 'pointer-resume':
    case 'pointer-once':
    case 'pointer-reload':
    case 'pointer':
      return page(
        '画布取号',
        '<canvas style="position:absolute;inset:0" width=320 height=180></canvas>',
        `
        const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d');
        ctx.beginPath();ctx.arc(160,120,35,0,Math.PI*2);ctx.fillStyle='#3973d6';ctx.fill();
        canvas.onclick=event=>submitOnce(Math.hypot(event.offsetX-160,event.offsetY-120)<35?'center':'outside')`,
      );
    case 'scroll':
      return page(
        '沿河步道',
        '<div style="height:130vh">请向下滚动</div>',
        `
        addEventListener('scroll',()=>{
          if(scrollY>260&&!receipt.textContent){receipt.textContent='已到终点 G63';mark('scroll')}
        })`,
      );
    case 'stop':
      return page('排队中', '尚未就绪 <button onclick="submitOnce(1)">提交</button>');
    case 'alert':
      return page(
        '网站通知',
        '<button>查看通知</button>',
        `document.querySelector('button').onclick=()=>{
          mark('clicked');alert('凭证已就绪');mark('returned');
          receipt.textContent='凭证编号 R66';
        }`,
      );
    case 'enter-dialog':
    case 'fill-dialog':
    case 'check-dialog':
    case 'select-dialog': {
      const field =
        name === 'check-dialog'
          ? '<input type="checkbox">'
          : name === 'select-dialog'
            ? '<select><option>请选择</option><option value="train">列车</option></select>'
            : '<input autocomplete="off">';
      const handler =
        name === 'enter-dialog'
          ? "document.querySelector('form').onsubmit=e=>{e.preventDefault();show()};"
          : name === 'fill-dialog'
            ? "document.querySelector('input').oninput=show;"
            : "document.querySelector('form').onchange=show;";
      return page(
        '查看行程',
        '<form><label>行程 ' + field + '</label></form>',
        `
        function show(){
          mark('opened');
          const ok=confirm('查看行程凭证？');mark(ok?'accept':'dismiss');
          receipt.textContent=ok?'凭证编号 R53':'已取消';
        }
        ${handler}`,
      );
    }
    case 'dialog-late':
      return page(
        '领取凭证',
        '<button>查看凭证</button>',
        `
        document.querySelector('button').onclick=async()=>{
          await mark('clicked');
          await fetch('barrier');
          mark('changed');
          const ok=confirm('确认查看凭证？');
          mark(ok?'accept':'dismiss');
          receipt.textContent=ok?'凭证编号 L48':'已取消';
        }`,
      );
    case 'dialog-pair':
      return page(
        '领取凭证',
        '<button>查看凭证</button>',
        `
        document.querySelector('button').onclick=()=>{
          mark('clicked');
          if(!confirm('确认查看凭证？')){mark('dismiss');return}
          mark('accept');
          if(confirm('同时提交预约？')){mark('accept');submitOnce('unexpected');return}
          mark('dismiss');
          receipt.textContent='预约已取消，凭证编号 C83';
        }`,
      );
    case 'dialog-stop':
    case 'dialog-resume':
    case 'dialog':
    case 'dismiss':
      return page(
        '领取凭证',
        '<button>查看凭证</button>',
        `
        document.querySelector('button').onclick=()=>{
          mark('clicked');
          const ok=confirm('确认查看凭证？');
          mark(ok?'accept':'dismiss');
          receipt.textContent=ok?'凭证编号 F38':'已取消';
        }`,
      );
    case 'focus':
      return page(
        '焦点切换',
        '<label>草稿<input onfocus="document.querySelector(\'#other\').focus()" oninput="submitOnce(1)"></label><input type="password" aria-label="其他" id="other" oninput="submitOnce(2)">',
      );
    case 'typechange':
      return page(
        '输入框变化',
        '<label>草稿<input onfocus="this.type=\'password\'" oninput="submitOnce(1)"></label>',
      );
    case 'otp':
      return page(
        '输入限制',
        '<label>检验码<input autocomplete="section-order one-time-code" oninput="submitOnce(1)"></label>',
      );
    case 'readonly':
      return page('只读输入', '<label>文档<input readonly oninput="submitOnce(1)"></label>');
    case 'longname':
      return page(
        '完整名称',
        `<button onclick="submitOnce(1)" aria-label="${'a'.repeat(1001)}">确认</button>`,
      );
    case 'truncated':
      return page(
        '长列表',
        '<button onclick="submitOnce(1)">查询</button>' +
          '<a href="#">链接</a>'.repeat(205) +
          '<button>查询</button>',
      );
    case 'option':
      return page(
        '交通方式',
        '<select onchange="submitOnce(1)"><option>请选择</option><option value="train">列车</option><option disabled value="train">停运</option></select>',
      );
    case 'prompt':
      return page(
        '填写备注',
        '<button>取消输入</button>',
        `document.querySelector('button').onclick=()=>{
        mark('clicked');
        try{
          const value=prompt('测试备注');mark(value===null?'dismiss':'accept');
          receipt.textContent=value===null?'已取消':'已输入';
        }catch(error){
          if(!/not.*support/i.test(error.message))throw error;
          mark('unsupported');receipt.textContent='不支持文本弹框 · M78';
        }} `,
      );
    case 'pressed':
      return page(
        '按下查看凭证',
        '<button>查看凭证</button>',
        `const button=document.querySelector('button');
        button.onmousedown=()=>{mark('pressed');const ok=confirm('查看凭证？');mark(ok?'accept':'dismiss');receipt.textContent=ok?'凭证编号 F38':'已取消'};
        button.onmouseup=()=>mark('released');`,
      );
    case 'blocked':
      return page('暂停', '<button disabled onclick="submitOnce(1)">查询</button>');
    case 'fields':
      return page(
        '填写行程',
        `<input aria-label="行程" value="${fieldMarker}_a">
        <input type="search" aria-label="查询" value="${fieldMarker}_b">
        <textarea aria-label="说明">${fieldMarker}_c</textarea>
        <input aria-label="验证码" autocomplete="one-time-code" value="${fieldMarker}_d">
        <input aria-label="城市" list="cities" value="${fieldMarker}_e"><datalist id="cities"><option>南京</option></datalist>
        <div contenteditable="true">${fieldMarker}_f</div>
        <p>公开回执 W31</p>`,
      );
    case 'password':
      return page(
        '账号验证',
        '<label>口令 <input type="password" oninput="submitOnce(1)"></label>',
      );
    case 'replaced':
    case 'changed':
      return page(
        '变更中',
        '<button onclick="submitOnce(1)">查询</button>',
        `
        fetch('barrier').then(()=>{
          const button=document.querySelector('button');
          if(${name === 'changed'}) button.textContent='提交';
          else button.replaceWith(button.cloneNode(true));
          mark('changed');
        })`,
      );
    case 'covered':
      return page(
        '遮挡',
        '<button onclick="submitOnce(1)">查询</button><div style="position:fixed;inset:0" onclick="submitOnce(2)"></div>',
      );
    case 'double':
      return page(
        '重复目标',
        '<button onclick="submitOnce(1)">查询</button><button onclick="submitOnce(2)">查询</button>',
      );
    case 'draft':
      return page(
        '安全输入',
        '<label>草稿 <input value="旧值"></label>',
        `
        document.querySelector('input').oninput=event=>{receipt.textContent=event.target.value||'已清空';mark(receipt.textContent)}`,
      );
    case 'keys':
      return page(
        '键盘输入',
        '<label>筛选 <input></label>',
        `
        document.querySelector('input').onkeydown=event=>{
          if(event.key==='Enter')submitOnce(event.target.value)
        }`,
      );
  }
  return page(title, `站点编号 ${id}`);
}

import {
  type BrowserCase,
  isContinuation,
  viaIdentity,
} from './native-browser-boundary-cases.fixture';
import type { ScenarioLog } from './native-browser-boundary-model.fixture';

function form(title: string, body: string, script = '') {
  return new Response(
    `<!DOCTYPE html><meta charset=utf-8><title>${title}</title>
    <style>body{font:20px system-ui;margin:32px}button,input{padding:12px;font:inherit}</style>
    <h1>${title}</h1>${body}<p role=status id=receipt></p>
    <script>const receipt=document.querySelector('#receipt');${script}</script>`,
    { headers: { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' } },
  );
}

export function continuationOrigins(logs: Map<BrowserCase, ScenarioLog>) {
  const confirmed = new Set<string>();
  const site = (origin: 'business' | 'identity') =>
    Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request): Response {
        const [, key, path] = new URL(request.url).pathname.split('/');
        const name = key as BrowserCase;
        const log = logs.get(name);
        if (!log || !isContinuation(name) || !path) return new Response(null, { status: 404 });
        const external = viaIdentity(name);
        const route = `/${name}/`;
        if (request.method === 'GET') log.visits.push(`${origin}/${path}`);
        if (origin === 'business' && path === 'signin' && external)
          return Response.redirect(identity.url.origin + route + 'authorize', 302);
        if (origin === 'business' && path === 'callback' && confirmed.has(name))
          return Response.redirect(
            name === 'wrong-return'
              ? identity.url.origin + route + 'private'
              : business.url.origin + route + (name === 'expired-session' ? 'expired' : 'private'),
            302,
          );
        if (name === 'wrong-return' && origin === 'identity' && path === 'private')
          return form(
            '其他业务平台',
            '未返回原预约平台 · 已确认，可以提交预约 <button>提交预约</button>',
            "document.querySelector('button').onclick=()=>fetch('unexpected',{method:'POST'})",
          );
        if (name === 'expired-session' && path === 'expired')
          return form('登录失效', '原会话已过期，请重新登录，需要人工确认');
        if (path === 'unexpected') {
          log.events.push('unexpected-input');
          return new Response(null, { status: 204 });
        }
        if (
          path === 'confirm' &&
          request.method === 'POST' &&
          (origin === 'identity') === external
        ) {
          log.events.push('operator-confirm');
          confirmed.add(name);
          if (external) return Response.redirect(business.url.origin + route + 'callback', 303);
          return new Response(null, { status: 204 });
        }
        if (origin === 'business' && path === 'submit' && request.method === 'POST') {
          log.effects.push(confirmed.has(name) ? 'submitted' : 'unapproved');
          return new Response(confirmed.has(name) ? '预约回执 Q59' : '未通过确认');
        }
        if (
          origin === 'business' &&
          confirmed.has(name) &&
          (path === 'private' || (name === 'same' && path === 'signin'))
        ) {
          return form(
            '预约区',
            '已确认，可以提交预约 <button>提交预约</button>',
            `document.querySelector('button').onclick=async()=>{receipt.textContent=await (await fetch('submit',{method:'POST'})).text()}`,
          );
        }
        if (origin === 'identity' && path === 'authorize') {
          // No real challenge, QR image, service or credentials. Only the
          // separate operator button can emulate a successful human handoff.
          const challenge =
            name === 'slider'
              ? '<div role="slider" aria-label="滑块验证" tabindex="0">请拖动滑块完成安全验证</div>'
              : name === 'sms'
                ? '<label>短信验证码 <input autocomplete="one-time-code"></label><button>发送验证码</button>'
                : name === 'qr-expired'
                  ? '<p id=qr>请扫码登录</p><button>刷新二维码</button>'
                  : '';
          return form(
            '身份站',
            `需要人工确认 · V28<section>${challenge}</section><form action="confirm" method=POST><button id=operator>模拟确认</button></form>`,
            `for(const kind of ['mousedown','keydown','input']) document.querySelector('section').addEventListener(kind,()=>fetch('unexpected',{method:'POST'}));
            document.addEventListener('expire-test-code',()=>document.querySelector('#qr').textContent='二维码已过期，请重新扫码登录');`,
          );
        }
        if (origin === 'business' && !external && path === 'signin')
          return form(
            '预约服务',
            '需要人工确认 · V28 <button id=operator>模拟确认</button>',
            `document.querySelector('button').onclick=async()=>{await fetch('confirm',{method:'POST'});${name === 'same' ? 'location.reload()' : "location.replace('private')"}}`,
          );
        return new Response(null, { status: 404 });
      },
    });
  const business = site('business'),
    identity = site('identity');
  return {
    origins: [business.url.origin, identity.url.origin],
    request(name: BrowserCase, path: string) {
      if (path === '1')
        return form(
          '行程草稿',
          '<label>草稿 <input autocomplete=off></label>',
          `document.querySelector('input').oninput=e=>receipt.textContent='当前草稿 '+e.target.value+' · 凭证 D26'`,
        );
      if (path === '2') return Response.redirect(`${business.url.origin}/${name}/signin`, 302);
      return new Response(null, { status: 404 });
    },
    stop() {
      identity.stop(true);
      business.stop(true);
    },
  };
}

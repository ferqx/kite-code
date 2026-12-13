import { randomBytes } from 'node:crypto';

const outcomes = {
  saved: [200, '授权已保存', '请返回 Kite 查看插件连接状态。你可以关闭此页面。'],
  cancelled: [200, '已取消授权', '你可以关闭此页面，返回 Kite。'],
  timeout: [504, '授权超时', '请返回 Kite 重新授权。'],
  failed: [502, '授权未完成', '请返回 Kite 查看失败原因，然后重新授权。'],
  unknown: [503, '授权结果待确认', '请返回 Kite 核对原操作的结果。'],
  mismatch: [400, '无法验证授权来源', '请返回 Kite 重新授权。'],
  stale: [409, '本次授权已失效', '请返回 Kite 重新授权。'],
} as const;

export type PluginAuthorizationOutcome = keyof typeof outcomes;

// The browser must never render provider text or copy the code, state or token.
// Replace the address in place, without a second request to the one-shot listener.
export function pluginAuthorizationPage(outcome: PluginAuthorizationOutcome) {
  const [status, title, detail] = outcomes[outcome];
  const nonce = randomBytes(18).toString('base64');
  const saved = outcome === 'saved';
  const icon = saved
    ? 'M5 12l5 5L20 7'
    : outcome === 'cancelled'
      ? 'M6 6l12 12M18 6L6 18'
      : 'M12 5v9m0 4v.5';
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} · Kite</title>
  <script nonce="${nonce}">history.replaceState(null, '', location.pathname)</script>
  <style nonce="${nonce}">
    :root { color-scheme: light dark; font: 15px/1.6 system-ui, sans-serif }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: light-dark(#fafafa,#171717); color: light-dark(#202020,#eee) }
    main { text-align: center; max-width: 28rem; padding: 2rem }
    svg { color: ${saved ? 'light-dark(#197148,#89d7a7)' : 'light-dark(#725321,#edc486)'}; background: color-mix(in srgb, currentColor 12%, transparent); padding: 14px; border-radius: 50% }
    h1 { font-size: 1.5rem; margin: 1rem 0 .5rem; font-weight: 600 }
    p { margin: 0; color: light-dark(#606060,#bbb) }
  </style>
</head>
<body>
  <main>
    <svg aria-hidden="true" viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${icon}"/></svg>
    <h1>${title}</h1>
    <p>${detail}</p>
  </main>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'content-security-policy': `default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'`,
    },
  });
}

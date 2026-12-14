import { snapshotNames } from './snapshot-text';

const promptRoles = new Set([
  'statictext',
  'dialog',
  'heading',
  'iframe',
  'slider',
  'textbox',
  'image',
]);

// Visible prompts are stop signals only. Their absence is never proof of
// authentication, and a plain login link or ordinary range is insufficient.
export function verificationPrompt(snapshot: string, title: string) {
  const prompts = [title.trim(), ...snapshotNames(snapshot, promptRoles)];
  const has = (pattern: RegExp) => prompts.some((line) => pattern.test(line));
  // Explicit redirect errors can appear alongside an enabled business
  // button. They can stop input, but never stand in for a required URL.
  if (
    has(
      /^(?:登录|授权|认证)?(?:回调|重定向|回跳)(?:地址|域名|链接|网址|URL)(?:不匹配|不合法|不一致|无效|错误|未授权)(?:$|[，。！：\s])/i,
    ) ||
    has(
      /^(?:未能?|无法)(?:返回|跳回|回到)(?:原|指定的?)[\p{Script=Han}]{0,12}(?:应用|平台|网站|站点|系统)(?:$|[，。！：\s])/u,
    ) ||
    has(
      /^(?:error(?: \d{3})?\s*:\s*)?(?:redirect_uri_mismatch|invalid redirect (?:url|uri))(?:$|[.\s:])/i,
    )
  )
    return 'unexpected_destination';
  if (has(/(?:二维码|扫码|登录码).{0,8}(?:失效|过期)|(?:QR code|scan code).{0,12}expired/i))
    return 'qr_expired';
  if (
    has(
      /(?:拖动|向右滑动|滑动|滑块|拼图).{0,12}(?:安全验证|验证|校验|拼图|完成拼合)|(?:slider|slide to) (?:verify|verification|captcha)/i,
    )
  )
    return 'slider';
  if (
    has(
      /(?:扫码|扫一扫|扫描二维码).{0,10}(?:确认|登录|登入|授权)|(?:请|使用).{0,10}(?:扫码|扫描二维码)|scan (?:the )?QR code to (?:log|sign) in/i,
    )
  )
    return 'qr_code';
  if (
    has(
      /(?:手机|短信|动态|登录|安全)验证码|(?:请输入|获取|发送).{0,6}验证码|(?:verification|one.time) code/i,
    )
  )
    return 'verification_code';
  if (
    has(
      /(?:请|需要|进行|完成).{0,8}(?:人机验证|安全校验|安全验证|身份验证|身份核验|二次验证|人工确认)|^(?:人机验证|安全验证|身份验证|图形验证码|captcha)$|verify (?:you are human|your identity)/i,
    )
  )
    return 'verification';
  if (
    /^(?:登录|登录验证|sign in|log in)$/i.test(title.trim()) ||
    has(
      /请(?:先|重新)?登录|需(?:要)?(?:先)?登录|登录后(?:方可|才能|可继续)|(?:登录状态|会话|登录).{0,5}(?:过期|失效)|(?:sign[- ]?in|login|authentication) (?:is )?required|(?:please |must )(?:log|sign) in\b/i,
    )
  )
    return 'sign_in';
  return undefined;
}

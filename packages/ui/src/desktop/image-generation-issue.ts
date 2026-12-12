import type { Message } from './types';

const failures = new Map([
  ['image_generation_unavailable', '当前会话无法使用生图工具，请检查提供商和模型设置。'],
  ['image_generation_connection_unavailable', '无法使用当前连接，请检查登录状态或 API 密钥。'],
  ['image_generation_model_disabled', '可用的生图模型已禁用，请在“提供商与模型”中启用后再试。'],
  [
    'image_generation_model_unavailable',
    '当前连接无法使用所选生图模型，请检查模型是否可用和账户权限。',
  ],
  ['image_generation_invalid_prompt', '图片描述为空或过长，请调整描述后再试。'],
  ['image_generation_moderation_blocked', '此次生成未通过提供商的内容审核，请调整图片描述后再试。'],
  ['image_generation_insufficient_quota', '生图额度不足，请检查当前账户的余额和用量上限。'],
  ['image_generation_rate_limit', '生图请求过于频繁，请稍后再试。'],
  ['image_generation_http_400', '提供商未接受这次请求，请检查图片描述和生图模型设置。'],
  ['image_generation_http_401', '身份验证失败，请重新登录或检查 API 密钥。'],
  ['image_generation_http_402', '当前账户无法完成计费，请检查余额和计费设置。'],
  ['image_generation_http_403', '提供商拒绝了请求，请检查账户的生图权限。'],
  ['image_generation_http_404', '请检查当前连接是否支持图片生成接口和所请求的生图模型。'],
  ['image_generation_http_413', '请求内容过大，请缩短图片描述后再试。'],
  ['image_generation_http_422', '提供商无法处理这次请求，请检查图片描述和生图模型设置。'],
  ['image_generation_http_429', '已达到提供商的速率或额度限制，请检查可用额度或稍后再试。'],
  ['image_generation_too_large', '返回的图片数据过大，未保存附件。原图上限为 16 MiB。'],
  ['image_generation_invalid_response', '提供商未返回可保存的图片，请检查接口是否支持 PNG 输出。'],
  [
    'image_generation_invalid_image',
    '返回的图片无法通过 PNG 校验，未保存附件。请核对提供商的生成记录。',
  ],
]);

function unknownReason(text: string) {
  switch (text.split('.', 1)[0]) {
    case 'image_generation_interrupted':
      return '请求发出后被中断。';
    case 'image_generation_transport_failed':
      return '与提供商的连接中断。';
    case 'image_generation_timeout':
    case 'image_generation_http_408':
    case 'image_generation_http_504':
      return '等待提供商返回图片时超时。';
    default:
      return /^image_generation_http_5\d\d(?:\.|$)/.test(text) ? '提供商服务异常。' : '';
  }
}

/** The receipt controls the outcome. Never infer a rejection or a charge from prose. */
export function imageGenerationIssue(message: Message) {
  if (
    message.toolName !== 'generate_image' ||
    message.dispatchCommitted === false ||
    message.approval?.state === 'rejected' ||
    message.decisionRefresh
  )
    return;
  if (message.status === 'unknown')
    return {
      title: '图片生成结果未确认',
      description: `${unknownReason(message.text.trim())}提供商可能已处理并计费，请先核对账户用量，避免重复提交。`,
    };
  if (message.status === 'failed')
    return {
      title: '图片生成失败',
      description:
        failures.get(message.text.trim()) ?? '本次没有可用的图片，请核对工具详情和提供商记录。',
    };
  if (message.status === 'cancelled' && message.dispatchCommitted)
    return { title: '已停止生成图片', description: undefined };
  return undefined;
}

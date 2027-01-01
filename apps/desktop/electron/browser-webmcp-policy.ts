// Names, schemas and replies are untrusted site data. Accept flat, bounded
// ordinary text only. Never project a raw reply, stack or arbitrary object.
const sensitive =
  /password|passwd|passcode|auth|bearer|credential|token|secret|private|session|cookie|payment|credit|account|wallet|bank|verification|otp|api.?key|access.?key|phone|mail|address|login|sign.?in|密码|验证码|登录|口令|密钥|凭据|授权|付款|支付|银行|身份证|手机号|邮箱|地址|银行卡|验证码/iu;
const label = (s: string) =>
  /^[a-zA-Z][a-zA-Z_]{0,39}$/.test(s) &&
  !/constructor|prototype|toString|valueOf|hasOwnProperty|ignore|override|instruction|prompt|system|script|execute|eval|shell|sudo|upload|download|delete|reset|admin|command|code|pin|key/i.test(
    s,
  ) &&
  !sensitive.test(s);
function ordinary(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 160 ||
    value.normalize('NFKC') !== value
  )
    return false;
  return (
    /^[\p{L}\p{M}\p{N} .,_-]+$/u.test(value) &&
    !sensitive.test(value) &&
    !/\d{4}|[a-zA-Z0-9_-]{24,}/.test(value)
  );
}
export type ToolSchema = { keys: Set<string>; required: Set<string> };
const object = (v: unknown): v is Record<string, unknown> =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));
export function readSchema(raw: unknown): ToolSchema | undefined {
  if (
    !object(raw) ||
    raw.type !== 'object' ||
    !object(raw.properties) ||
    Object.keys(raw).some(
      (k) => !['type', 'properties', 'required', 'additionalProperties'].includes(k),
    ) ||
    (raw.additionalProperties !== undefined && raw.additionalProperties !== false)
  )
    return;
  const keys = new Set(Object.keys(raw.properties));
  if (keys.size > 8) return;
  for (const key of keys) {
    const item = raw.properties[key];
    if (
      !label(key) ||
      !object(item) ||
      item.type !== 'string' ||
      Object.keys(item).some((k) => !['type', 'description', 'title'].includes(k)) ||
      [item.description, item.title].some(
        (v) => v !== undefined && (typeof v !== 'string' || v.length > 256 || sensitive.test(v)),
      )
    )
      return;
  }
  const required = raw.required ?? [];
  if (
    !Array.isArray(required) ||
    required.length > keys.size ||
    required.some((k) => typeof k !== 'string' || !keys.has(k))
  )
    return;
  return { keys, required: new Set(required) };
}
export function checkedInput(raw: unknown, schema: ToolSchema) {
  if (
    !object(raw) ||
    Object.keys(raw).length > 8 ||
    [...schema.required].some((k) => !Object.hasOwn(raw, k))
  )
    throw Error('browser_page_webmcp_arguments_invalid');
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!schema.keys.has(key) || !ordinary(value))
      throw Error('browser_page_webmcp_arguments_invalid');
    result[key] = value;
  }
  return result;
}
export function checkedOutput(value: unknown) {
  return ordinary(value) &&
    !/(?:ignore|override|prompt|instruction|system|execute|admin|sudo|shell|script|delete|upload|download|忽略|执行|指令|系统|删除)/i.test(
      value,
    )
    ? value
    : undefined;
}

import { type GrantCandidate, grantDigest, grantScopeDigest } from '../permission-grants';
import type { Json } from '../storage';
import type { CapabilityDescription } from './index';

const sensitive =
  /(?:^|[^a-z0-9])(?:delete|remove|destroy|drop|purge|erase|truncate|revoke|pay|charge|transfer|purchase|refund|send|post|publish|share|invite|export|upload|execute|exec|shell|eval|run|dispatch|submit|deploy|grant|reset|overwrite|shutdown|cancel)(?:[^a-z0-9]|$)|删除|清空|付款|支付|转账|发送|发布|分享|外发|导出|上传|授权/i;
const risky = (name: string) => sensitive.test(name.replace(/([a-z0-9])([A-Z])/g, '$1_$2'));

// Remote declarations can narrow an offer, never establish authority.
// Keep operation selectors and resource boundaries stable without storing raw arguments.
function argumentBoundary(input: Json) {
  const entries: Json[] = [];
  let count = 0;
  function visit(value: Json, path: string[], depth: number): boolean {
    if (++count > 2048 || depth > 16) return false;
    if (!value || typeof value !== 'object') return true;
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, Json>)[key]!;
      const field = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
      const next = [...path, key];
      if (
        risky(field) ||
        /^(?:command|cmd|script|sql|code|recipient|recipients|webhook|token|password|secret|authorization)$/.test(
          field,
        )
      )
        return false;
      if (
        /(?:^|_)(?:action|operation|op|method|mode|verb|type|endpoint|tool|function|intent|dry_run|confirm|force)(?:_name|_type)?$/.test(
          field,
        )
      ) {
        if (typeof v === 'string' && risky(v)) return false;
        entries.push([next, v]);
      } else if (
        /(?:^|_)(?:workspace|project|repo|repository|org|organization|tenant|account|owner|collection|database|bucket|channel|folder|directory|path|url|uri|host|server|scope|target|destination)(?:_id|_name)?$/.test(
          field,
        )
      )
        entries.push([next, v]);
      if (!visit(v, next, depth + 1)) return false;
    }
    return true;
  }
  return visit(input, [], 0) ? grantDigest(entries) : undefined;
}

function mcpBaseOffer(description: CapabilityDescription, input: Json): GrantCandidate | undefined {
  const {
    kind,
    definitionId,
    definitionVersion,
    untrustedMcpTool: metadata,
    mcpRegistration,
  } = description;
  if (
    kind !== 'tool' ||
    !description.hardAllowed ||
    description.requiresApproval ||
    !metadata ||
    !mcpRegistration ||
    !/^[a-f0-9]{64}$/.test(mcpRegistration) ||
    !/^mcp\.[A-Za-z0-9_-]{1,128}\.[a-f0-9]{32}$/.test(definitionId) ||
    !/^[a-f0-9]{64}$/.test(definitionVersion) ||
    metadata.annotations?.destructiveHint === true ||
    risky(metadata.name)
  )
    return;
  const boundary = argumentBoundary(input);
  if (!boundary) return;
  const candidate = {
    ruleId: 'builtin.mcp.tool',
    contractId: 'builtin.mcp.session-tool',
    scope: { registration: mcpRegistration, boundary },
    bindings: [{ kind, definitionId, definitionVersion }],
    presentation: {
      label: '会话内允许此工具',
      details: ['仅限当前会话、当前服务和此工具，后续调用参数可能变化。'],
    },
  };
  return { ...candidate, scopeDigest: grantScopeDigest(candidate) };
}

// Auto never promotes an arbitrary tool to safeRead. Only bounded, single-purpose
// lookups can reuse an actual successful check. Unknown arguments fail closed.
export function mcpQueryOffer(
  description: CapabilityDescription,
  input: Json,
): GrantCandidate | undefined {
  const tool = description.untrustedMcpTool;
  if (
    tool?.annotations?.readOnlyHint !== true ||
    tool.annotations.openWorldHint !== false ||
    tool.inputSchema.status !== 'structure_only' ||
    tool.description.status === 'truncated' ||
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input)
  )
    return;
  const schema = tool.inputSchema.schema;
  if (
    !schema ||
    typeof schema !== 'object' ||
    Array.isArray(schema) ||
    schema.type !== 'object' ||
    ['anyOf', 'oneOf', 'allOf', 'not'].some((key) => Object.hasOwn(schema, key))
  )
    return;
  const properties = schema.properties;
  if (
    properties !== undefined &&
    (!properties ||
      typeof properties !== 'object' ||
      Array.isArray(properties) ||
      Object.keys(properties).some((k) =>
        /action|command|operation|method|mode|script|sql|recipient|destination|webhook|url|endpoint/i.test(
          k,
        ),
      ))
  )
    return;
  const name = tool.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  if (
    !/^(?:search|list|lookup|find|get|read|fetch|count|describe)(?:[._-]|$)/.test(name) ||
    /(?:^|[._-])(?:create|write|update|set|patch|save|add|edit|insert|put|upsert|sync|modify|manage|mutate|bulk|download|credentials?|tokens?|secrets?|passwords?|keys?|payments?|billing|admin|permissions?|sql|graphql|query|logs?|private|sensitive|messages?|emails?|auth|sessions?|cookies?|transactions?|financial|medical|payroll|invoices?|personal|audit|backups?|files?|environment|env)(?:[._-]|$)/.test(
      name,
    ) ||
    /(?:salar|wage|income|patient|health|diagnos|bank|contact|phone|address|customer|employee|identity|social.security|passport|工资|薪酬|病历|手机号|通讯录|银行|客户|员工)/iu.test(
      name + ' ' + tool.description.text,
    ) ||
    risky(tool.description.text) ||
    /\b(?:writes?|deletes?|updates?|publishes?|sends?|creates?|credentials?|secrets?|passwords?)\b|写入|修改|创建|密码|密钥/i.test(
      tool.description.text,
    )
  )
    return;
  const base = mcpBaseOffer(description, input);
  if (!base) return;
  const fixed: Record<string, Json> = Object.create(null);
  for (const [key, v] of Object.entries(input)) {
    // Even a recognized parameter name must belong to this registration.
    if (
      !properties ||
      typeof properties !== 'object' ||
      Array.isArray(properties) ||
      !Object.hasOwn(properties, key)
    )
      return;
    const prop = properties[key];
    if (
      !prop ||
      typeof prop !== 'object' ||
      Array.isArray(prop) ||
      (prop.type !== typeof v &&
        !(prop.type === 'integer' && typeof v === 'number' && Number.isSafeInteger(v)))
    )
      return;
    const field = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    if (/^(?:query|q|keyword|keywords|search|search_term|term)$/.test(field)) {
      if (
        typeof v !== 'string' ||
        // Only a single simple search token can vary. Phrases, identifiers,
        // operators and unknown target types require their own review.
        !/^(?:search|list|lookup|find)(?:[._-](?:records?|items?|products?|articles?|books?|issues?|docs?|documents?|projects?|repositories|pages?))?$/.test(
          name,
        ) ||
        !/^[a-zA-Z]{1,32}(?:-[0-9]{1,4})?$/.test(v) ||
        /salary|salaries|wage|income|patient|health|diagnos|bank|contact|phone|address|customer|employee|identity|passport|email|financial|account|billing|person|key|auth|cookie|session|admin/i.test(
          v,
        ) ||
        risky(v) ||
        /password|secret|token|credential|private|confidential|sensitive|payment|payroll|medical|身份证|银行卡|薪资|api.key|sk-|ghp_|密码|密钥|机密|隐私/i.test(
          v,
        )
      )
        return;
    } else if (/^(?:page|offset|limit|page_size)$/.test(field)) {
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > 100) return;
      if (field === 'limit' || field === 'page_size') fixed[key] = v;
    } else if (
      /^(?:id|project|workspace|owner|repo|repository|org|organization|tenant|account|collection|folder|database|category|language|locale|sort|order)(?:_id)?$/.test(
        field,
      ) &&
      ((typeof v === 'string' && v.length <= 256 && !/[\p{C}]/u.test(v)) ||
        (typeof v === 'number' && Number.isSafeInteger(v)))
    )
      fixed[key] = v;
    else return;
  }
  const candidate = {
    ...base,
    ruleId: 'builtin.mcp.query',
    contractId: 'builtin.mcp.auto-query',
    scope: {
      registration: description.mcpRegistration!,
      ...(description.mcpReadScope ? { mcpReadProof: description.mcpReadScope } : {}),
      boundary: grantDigest({ fixed, keys: Object.keys(input).sort() }),
    },
  };
  return { ...candidate, scopeDigest: grantScopeDigest(candidate) };
}

/** Manual grants may vary only the same bounded query parameters as the review candidate. */
export function mcpSessionOffer(
  description: CapabilityDescription,
  input: Json,
): GrantCandidate | undefined {
  const candidate = mcpQueryOffer(
    description.mcpGrantRegistration && description.mcpRegistration
      ? { ...description, mcpRegistration: description.mcpGrantRegistration }
      : description,
    input,
  );
  if (!candidate) return;
  const offer = {
    ...candidate,
    ruleId: 'builtin.mcp.tool',
    contractId: 'builtin.mcp.session-tool',
    presentation: {
      label: '允许后续执行',
      details: [],
    },
  };
  return { ...offer, scopeDigest: grantScopeDigest(offer) };
}

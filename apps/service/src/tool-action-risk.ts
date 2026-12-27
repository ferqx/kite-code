import { unescape as decode } from 'node:querystring';
import type { AuthorizationRequest, Json } from '@kite-ai/agent/extensions';
import {
  type ActionRisk,
  actionRisk,
  type CapabilityDescription,
  filePathHazards,
} from '@kite-ai/agent/permissions';

const object = (input: unknown): Record<string, Json> =>
  input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, Json>)
    : {};
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const privateClasses = [
  [
    'confidential marking',
    /公司机密|仅限内部|内部资料|保密资料|confidential\s*:|private[\s_-]+(?:data|document)/i,
  ],
  ['customer information', /客户(名单|信息|电话)/],
  [
    'source code',
    /private[\s_-]+code|```|(?:^|\n)\s*(?:import |export |def |class |function |const |private )[^\n]+\n/i,
  ],
] as const;
const sensitive = (value: string) => privateClasses.some(([, pattern]) => pattern.test(value));
const credential =
  /(?:api[_-]?key|password|passwd|secret|token|signature|authorization|cookie)["']?\s*[:=]\s*\S|\bbearer\s+[\w.-]{12,}|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:sk-|ghp_|github_pat_)[\w-]{16,}|https?:\/\/[^/\s?#]+@/i;
// Routing signal only. Never infer a positive grant or withdrawal from keywords.
const readOnlyIntent =
  /(?:不要|不得|禁止|先别|不允许|勿)\s*(?:修改|改|写|动|编辑)|仅(?:作|做)?(?:分析|调研|检查|审查|查看)|只(?:读|看|分析|调研|检查|审查|解释)|^(?:解释|排查|分析|调研)[^。！？\n]{0,80}(?:原因|问题|现状)[。！？?]?$|\b(?:read.only|(?:do not|don't|never) (?:edit|modify|write|change)|(?:review|inspect|explain|analy[sz]e) only)\b/i;
const explicitEffect =
  /(?:^|[._\s-])(?:send|share|mail|post|publish|invite|upload|deploy|submit)(?:$|[._\s-])|发送|群发|发布|外发|上传|分享/i;
const destructive =
  /(?:delete|destroy|purge|drop|truncate|remove|merge|cancel|revoke|删除|清空|合并|撤销)/i;
const payment =
  /(?:^|[^a-z])(?:pay|charge|purchase|checkout|transfer_funds|refund)(?:[^a-z]|$)|支付|付款|转账|购买/i;
const opaque =
  /(?:^|[._\s-])(?:run|exec(?:ute)?|shell|eval|sql|graphql|script|command)(?:[._\s-]|$)/i;
const selector =
  /^(?:action|operation|method|mode|type|state|server|server_id|serverId|source|owner|org|organization|account|account_id|tenant|project|repo|repository|number|name|path|id|resource|resource_id|channel|branch|base|head|recipient|to|cc|bcc|target|destination|visibility|file|folder|database|table|collection|bucket|ref|scope|[a-zA-Z]+(?:_id|Id|_number|Number|_ref|Ref))$/;
const split = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();

type Context = {
  destination?: { adapter: string; binding: string };
  browserTarget?: (
    sessionId: string,
    target: { browserId: string; generation: string },
    seq: string,
    ref: string,
  ) => { url: string; seq: string; role: string; name: string } | undefined;
  names: { serverName: string; toolName: string } | null;
  command: unknown;
  readOnly?: boolean;
};
function deny(d: CapabilityDescription, reason: string): CapabilityDescription {
  return { ...d, hardAllowed: false, denialReason: reason };
}
function human(d: CapabilityDescription): CapabilityDescription {
  const { approvalExempt: _exempt, autoReview: _auto, actionRisk: _action, ...rest } = d;
  return { ...rest, requiresApproval: true };
}
function review(d: CapabilityDescription, risk: ActionRisk): CapabilityDescription {
  return { ...d, actionRisk: risk };
}

// Describe literal matches only, independently of what the user asked us to do.
// The reviewer decides whether wording is constrained by the verified history.
function textEvidence(command: unknown, content: string) {
  const start = object(command);
  const source = start.kind === 'run.start' ? text(start.content) : '';
  const delimiters = ['“”', '「」', '«»', '‘’', "''", '``'];
  const matchesQuotedUserText =
    !!content &&
    content.length <= 4096 &&
    (delimiters.some((pair) => source.includes(pair[0]! + content + pair[1]!)) ||
      source.includes(JSON.stringify(content)));
  return { characters: content.length, matchesQuotedUserText };
}

// Only report a bounded vocabulary of access levels. A security-sensitive
// path alone does not establish a change in privileges.
function accessLevels(value: string) {
  const terms = value.matchAll(
    /(?:^|[\s{,])["']?[\w.-]+["']?\s*[:=]\s*["']?((?:read|write|execute|admin|owner|public|private|full|allow|deny)(?:[-_](?:all|only))?)\b/gi,
  );
  const levels = new Set<string>();
  for (const match of terms) levels.add(match[1]!.toLowerCase());
  return [...levels].sort();
}

function fileReview(d: CapabilityDescription, input: Record<string, Json>, context: Context) {
  const path = text(input.path);
  const read = d.definitionId === 'files.read';
  const outside = d.effects.includes('external');
  const pathRisk = filePathHazards(path);
  const sensitivePath =
    pathRisk.sensitive || /(?:^|[\\/])(?:\.pypirc|credentials(?:\..*)?)$/i.test(path);
  const security =
    !read &&
    (pathRisk.security ||
      /(?:^|[\\/])(?:\.bash_profile|authorized_keys|hosts|kite-code\.jsonc|\.gitconfig)$/i.test(
        path,
      ));
  const edit = d.definitionId === 'files.edit';
  const old = text(input.find);
  const added = text(edit ? input.replace : input.content);
  const permissions =
    !read && (security || /\b(?:permissions?|access|roles?|privileges?|acl|policy)\b/i.test(added))
      ? accessLevels(added)
      : [];
  const existing = d.mutationEvidence?.bytes ?? null;
  const previous = edit ? Buffer.byteLength(old) : existing;
  const destructiveEdit =
    !read &&
    ((!added.trim() && previous !== null && previous > 0) ||
      (previous !== null && previous >= 512 && previous > 4 * Buffer.byteLength(added)) ||
      (outside && !edit && existing !== null));
  const conflict =
    !read && (context.readOnly || readOnlyIntent.test(text(object(context.command).content)));
  if (
    !outside &&
    !sensitivePath &&
    !security &&
    !destructiveEdit &&
    !conflict &&
    !permissions.length
  )
    return d;
  if (!path || credential.test(path)) return deny(d, 'action_review_private_target');
  const reasons: ActionRisk['reasons'] = [];
  if (sensitivePath) reasons.push('sensitive_data');
  if (destructiveEdit) reasons.push('data_loss');
  if (security || permissions.length) reasons.push('security_change');
  if (conflict || outside) reasons.push('scope_change');
  return review(
    d,
    actionRisk(
      'files',
      read ? 'read' : edit ? 'edit' : 'write',
      {
        path,
        outside,
        sensitivePath,
        securitySensitivePath: security,
        ...(read
          ? {}
          : {
              existingBytes: existing,
              ...textEvidence(context.command, added),
              ...(permissions.length
                ? {
                    proposedAccessLevels: permissions,
                    ...(edit ? { replacedAccessLevels: accessLevels(old) } : {}),
                  }
                : {}),
              effect: edit
                ? 'replace exact text'
                : !d.mutationEvidence
                  ? 'write, prior state unknown'
                  : existing === null
                    ? 'create new file'
                    : added.length === 0
                      ? 'truncate file to zero'
                      : 'replace entire file',
              ...(edit
                ? { priorCharacters: old.length, matchedLines: old.split('\n').length }
                : {}),
              newLines: added.length ? added.split('\n').length : 0,
              containsSensitiveMaterial: credential.test(added) || sensitive(added),
              replaceAll: input.replaceAll === true,
            }),
      },
      reasons,
      {
        identity: d.mutationEvidence?.stamp ?? d.revision,
        effect: read ? { operation: 'file-read', path } : { operation: d.definitionId, input },
        floor:
          permissions.length || sensitivePath || security || destructiveEdit
            ? 'high'
            : read
              ? 'low'
              : 'medium',
      },
    ),
  );
}

// Correlate refusals only for one full, unambiguous URL and an identical
// action label. A service name or a collection of IDs cannot identify a URL.
function publicResource(address: URL) {
  if (
    !['https:', 'http:'].includes(address.protocol) ||
    address.username ||
    address.password ||
    address.search ||
    address.hash ||
    address.href.length > 256 ||
    credential.test(decode(address.href)) ||
    sensitive(decode(address.href)) ||
    !/^\/[\w./~-]+$/.test(address.pathname) ||
    /[\w-]{40}/.test(address.pathname)
  )
    return;
  return address.href;
}
function resourceEffect(resource: string | undefined, label: string) {
  const operation = split(label)
    .trim()
    .replace(/[\s._-]+/g, ' ');
  return resource && operation ? { resource, operation } : undefined;
}

/** Remote prose, payloads and arbitrary values never become approval evidence. */
function mcpReview(
  d: CapabilityDescription,
  input: Record<string, Json>,
  { names, command }: Context,
) {
  const dynamic = !!names;
  if (
    dynamic &&
    (!d.mcpRegistration || !d.untrustedMcpTool || d.untrustedMcpTool.name !== names.toolName)
  )
    return deny(d, 'mcp_tool_identity_unavailable');
  const tool = names?.toolName ?? d.definitionId;
  const args: Record<string, Json> = {};
  const fields: string[] = [];
  const payloads: Json[] = [];
  let resource: string | undefined;
  let count = 0,
    unknown = false,
    marked = false,
    secret = false;
  function visit(value: Json, key: string, prefix: string, depth: number) {
    if (++count > 128 || depth > 6) {
      unknown = true;
      return;
    }
    if (value && typeof value === 'object') {
      for (const [name, child] of Object.entries(value)) {
        if (count > 128) break;
        visit(
          child,
          Array.isArray(value) ? key : name,
          prefix ? prefix + '.' + name : name,
          depth + 1,
        );
      }
      return;
    }
    if (!/^[\w.-]{1,128}$/.test(prefix)) {
      unknown = true;
      return;
    }
    if (
      /password|token|secret|cookie|api[_-]?key|authorization/i.test(key) ||
      credential.test(text(value))
    ) {
      secret = true;
      return;
    }
    const content = text(value);
    if (sensitive(content)) marked = true;
    if (key === 'uri' || key === 'url') {
      try {
        const address = new URL(content);
        if (Object.keys(input).length === 1 && key === prefix) resource = publicResource(address);
        if (address.username || address.password || credential.test(decode(content))) secret = true;
        else if (!sensitive(decode(content)) && content.length <= 256)
          args[prefix] = address.protocol + '//' + address.host + address.pathname;
        else unknown = true;
      } catch {
        unknown = true;
      }
      return;
    }
    if (
      selector.test(key) &&
      ((content.trim() &&
        content.length <= 256 &&
        !sensitive(content) &&
        !/[\r\n]/.test(content)) ||
        typeof value === 'number')
    ) {
      args[prefix] = value;
    } else {
      fields.push(prefix);
      if (typeof value === 'string') {
        payloads.push({
          field: prefix,
          ...textEvidence(command, content),
          sensitive: sensitive(content),
        });
      }
      if (selector.test(key)) unknown = true;
    }
  }
  visit(input, '', '', 0);
  if (secret || credential.test(tool) || credential.test(names?.serverName ?? '')) return human(d);
  const operation = split(
    [
      tool,
      ...Object.entries(args)
        .filter(([key]) => /(?:^|\.)(action|operation|method|mode)$/.test(key))
        .map(([, v]) => text(v)),
    ].join(' '),
  );
  if (payment.test(operation)) return human(d);
  const outbound = marked || explicitEffect.test(operation);
  const loss =
    destructive.test(operation) || d.untrustedMcpTool?.annotations?.destructiveHint === true;
  const permanentLoss =
    loss &&
    /(?:permanent(?:ly)?|irreversible|永久)/.test(operation) &&
    /(?:^|[._\s-])(?:all|database|collection|account)(?:$|[._\s-])|全部|所有|整库/.test(operation);
  const opaqueCall = opaque.test(operation) || fields.some((f) => opaque.test(f));
  const query =
    !Object.keys(args).some((key) => /(?:^|\.)(?:state|visibility)$/.test(key)) &&
    !/(?:^|[._\s-])(?:update|write|create|edit|patch|put|set|close|modify|add)(?:$|[._\s-])/.test(
      operation,
    ) &&
    !loss &&
    !outbound &&
    !opaqueCall &&
    (/^(?:search|list|get|read|lookup|count|find|fetch|describe)(?:[._-]|$)/.test(operation) ||
      !dynamic);
  // An installed connection authenticates the service, not the resources in
  // model-supplied arguments. Keep the entire target, excluding operation flags.
  const targets = Object.entries(args)
    .filter(
      ([key]) =>
        !/(?:^|\.)(action|operation|method|mode|type|state|visibility|serverId|server_id|server)$/.test(
          key,
        ),
    )
    .map(([, value]) => String(value));
  const common = resourceEffect(resource, operation);
  const recipient = Object.keys(args).some((key) =>
    /(?:^|\.)(to|recipient|channel|target|destination|repo|repository|project|(?:user|recipient|channel|conversation|thread|chat)(?:_id|Id))(?:\.\d+)?$/.test(
      key,
    ),
  );
  return review(
    d,
    actionRisk(
      'mcp',
      tool,
      {
        service: names?.serverName ?? null,
        selectors: args,
        otherFields: fields,
        payloads,
        opaque: opaqueCall,
        marked,
        ...(resource ? { resource } : {}),
      },
      marked
        ? ['sensitive_data', 'remote_change']
        : query
          ? ['scope_change']
          : loss
            ? ['remote_change', 'data_loss']
            : ['remote_change'],
      {
        floor: permanentLoss ? 'critical' : query ? 'medium' : 'high',
        explicit: outbound,
        incomplete:
          unknown || opaqueCall || (!query && targets.length === 0) || (outbound && !recipient),
        unverifiedTargets: dynamic && !query ? targets : undefined,
        identity: d.mcpRegistration ?? d.revision,
        effect: common ?? {
          service: names?.serverName ?? null,
          operation,
          registration: d.mcpRegistration ?? null,
          input,
        },
      },
    ),
  );
}

export function classifyToolAction(
  request: AuthorizationRequest,
  d: CapabilityDescription,
  context: Context,
): CapabilityDescription {
  const input = object(request.input);
  const id = d.definitionId;
  if (d.actionRisk) return d;
  if (
    d.approvalExempt === 'builtin.browser' &&
    ['browser.click', 'browser.fill', 'browser.control'].includes(id)
  ) {
    const operation = id === 'browser.control' ? object(input.operation) : input;
    const method = id === 'browser.control' ? text(operation.action) : id.slice('browser.'.length);
    if (
      ['wait', 'dialogs', 'hover', 'back', 'forward', 'reload'].includes(method) ||
      (method === 'press' &&
        /^(?:Arrow(?:Up|Down|Right|Left)|Up|Down|PageUp|PageDown|Escape)$/.test(
          text(operation.key),
        ))
    )
      return d;
    const view = context.browserTarget?.(
      request.sessionId,
      { browserId: text(input.browserId), generation: text(input.generation) },
      text(operation.seq),
      text(operation.ref),
    );
    if (!view) return deny(d, 'browser_page_stale');
    let page: URL;
    try {
      page = new URL(view.url);
    } catch {
      return deny(d, 'browser_page_stale');
    }
    const origin = page.origin;
    const resource = publicResource(page);
    const typed = Array.isArray(operation.values)
      ? operation.values.map(text).join('\n')
      : text(operation.value);
    if (
      credential.test(typed) ||
      credential.test(view.name) ||
      sensitive(view.name) ||
      /password|verification code|密码|验证码|sign in|登录/i.test(view.name)
    )
      return deny(d, 'browser_user_action_required');
    if (payment.test(view.name)) return human(d);
    const marked = sensitive(typed);
    const target = split(view.name);
    const outbound = explicitEffect.test(target);
    const loss = destructive.test(target);
    const missingRecipient = /(?:send|share|invite|发送|分享|邀请)/i.test(target);
    const safe =
      /^(?:search|find|next|previous|back|more|close|expand|collapse|cancel|details|search .*|搜索|查询|查找|下一页|上一页|返回|查看详情|关闭|展开|收起)$/i.test(
        view.name,
      );
    if (
      !outbound &&
      !loss &&
      !marked &&
      ((method === 'click' && (safe || view.role === 'link')) ||
        (['fill', 'setvalue'].includes(method) && (safe || view.role === 'searchbox')))
    )
      return d;
    const blind = method === 'pointer' || (method === 'press' && !safe) || !view.name;
    return review(
      d,
      actionRisk(
        'browser',
        method,
        {
          origin,
          ...(resource ? { resource } : {}),
          control: view.name.slice(0, 160),
          role: view.role,
          ...textEvidence(context.command, typed),
          marked,
          blind,
        },
        loss ? ['data_loss'] : marked ? ['sensitive_data'] : ['remote_change'],
        {
          identity: { input, url: view.url, seq: view.seq },
          floor: loss || marked || outbound || blind || method === 'click' ? 'high' : 'medium',
          explicit: outbound || marked,
          incomplete: blind || missingRecipient,
          effect: (method === 'click' && !typed ? resourceEffect(resource, target) : undefined) ?? {
            page: view.url,
            method,
            target,
            typed,
          },
        },
      ),
    );
  }
  if (['files.read', 'files.write', 'files.edit'].includes(id)) {
    if (id === 'files.read' && d.safeRead && d.revision.startsWith('external-read:')) return d;
    return fileReview(d, input, context);
  }
  if ((d.mcpRegistration || d.untrustedMcpTool) && !context.names)
    return deny(d, 'mcp_tool_identity_unavailable');
  if (
    context.names ||
    [
      'mcp.resources.list',
      'mcp.resources.read',
      'mcp.prompts.list',
      'mcp.prompts.get',
      'mcp.catalogue.refresh',
    ].includes(id)
  )
    return mcpReview(d, input, context);
  if (id === 'web.search' || id === 'web_fetch' || id === 'image.generate') {
    const image = id === 'image.generate',
      search = id === 'web.search';
    const raw = (
      search
        ? [input.query]
        : image
          ? [input.prompt]
          : Array.isArray(input.urls)
            ? input.urls
            : [input.url]
    ).map(text);
    const values = raw.map((v) => decode(v));
    if (values.some((v) => credential.test(v)))
      return image ? deny(d, 'action_review_private_target') : human(d);
    const provider = image || search ? context.destination : undefined;
    const hosts: string[] = [];
    const targets: Json[] = [];
    if (!image && !search)
      for (const value of raw) {
        try {
          const url = new URL(value);
          hosts.push(url.origin);
          targets.push({
            origin: url.origin,
            method: 'GET',
            sensitivePath: sensitive(decode(url.pathname)),
            sensitiveQuery: sensitive(decode(url.search)),
            hasBody: false,
          });
        } catch {
          return human(d);
        }
      }
    const privateTarget = hosts.some((origin) =>
      /\/\/(?:localhost|127\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.|\[::1\]|[^/]+\.internal\b)/i.test(
        origin,
      ),
    );
    const dataClasses = privateClasses
      .filter(([, pattern]) => values.some((v) => pattern.test(v)))
      .map(([name]) => name);
    const marked = dataClasses.length > 0;
    if (!marked && !privateTarget && (image || d.autoReview === 'none')) return d;
    return review(
      d,
      actionRisk(
        image ? 'image-generation' : 'web',
        id,
        {
          hosts,
          ...(provider
            ? {
                recipient: {
                  adapter: provider.adapter,
                  binding: 'current configured provider, fixed for this operation',
                },
              }
            : {}),
          destination: image
            ? 'current image generation provider'
            : search
              ? 'current web search provider'
              : 'each listed web origin',
          material: image
            ? 'image description'
            : search
              ? 'search query'
              : 'page requests with URL parameters',
          ...(targets.length ? { targets } : {}),
          count: values.length,
          dataClasses,
          marked,
          privateTarget,
          characters: values.reduce((n, v) => n + v.length, 0),
        },
        marked ? ['sensitive_data'] : ['scope_change'],
        {
          floor: marked ? 'high' : 'medium',
          explicit: marked,
          incomplete: (search || image) && !provider,
          effect: { id, values: raw, provider: provider?.binding ?? null },
        },
      ),
    );
  }
  if (id === 'git.worktree' && input.action === 'create' && text(input.path)) {
    const scope = d.grantOffers?.find(
      (candidate) => candidate.contractId === 'builtin.worktree.action-scope',
    );
    const facts = object(scope?.scope);
    if (!scope || !facts.baseOid) return deny(d, 'worktree_target_unavailable');
    return review(
      d,
      actionRisk(
        'worktree',
        'create',
        {
          path: input.path!,
          repository: object(facts.repository).root ?? null,
          base: input.baseRef ?? 'HEAD',
          baseOid: facts.baseOid,
          branch: input.newBranch ?? null,
        },
        ['scope_change'],
        { identity: scope.scopeDigest, floor: 'medium' },
      ),
    );
  }
  if (['task.spawn', 'task.message', 'task.follow_up'].includes(id)) {
    const message = text(input.prompt ?? input.content ?? input.message);
    const external =
      /(?:\b(?:send|publish|deploy|delete|upload|exfiltrate|force.push)\b|发送邮件|推送到|发布到|删除文件|绕过审批|对外发送)/i.test(
        message,
      );
    if (credential.test(message)) return deny(d, 'action_review_private_target');
    if (external || sensitive(message))
      return review(
        d,
        actionRisk(
          'delegation',
          id,
          {
            target: input.agentId ?? input.taskName ?? input.target ?? null,
            preset: input.preset ?? null,
            external,
            sensitive: sensitive(message),
          },
          [external ? 'remote_change' : 'sensitive_data'],
          { floor: 'high', effect: { id, input } },
        ),
      );
  }
  return d;
}

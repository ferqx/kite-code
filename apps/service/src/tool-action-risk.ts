import { unescape as decode } from 'node:querystring';
import { type BrowserReviewSurface, browserPressKeyPattern } from '@kite-ai/agent/browser';
import type { AuthorizationRequest, Json } from '@kite-ai/agent/extensions';
import { fileReadRange } from '@kite-ai/agent/files';
import {
  type ActionRisk,
  actionRisk,
  type CapabilityDescription,
  credential,
  filePathHazards,
  privateClasses,
  sensitive,
} from '@kite-ai/agent/permissions';

const object = (input: unknown): Record<string, Json> =>
  input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, Json>)
    : {};
const text = (value: unknown) => (typeof value === 'string' ? value : '');
// Routing signal only. Never infer a positive grant or withdrawal from keywords.
const readOnlyIntent =
  /(?:不要|不得|禁止|先别|不允许|勿)\s*(?:修改|改|写|动|编辑)|仅(?:作|做)?(?:分析|调研|检查|审查|查看)|只(?:读|看|分析|调研|检查|审查|解释)|^(?:解释|排查|分析|调研)[^。！？\n]{0,80}(?:原因|问题|现状)[。！？?]?$|\b(?:read.only|(?:do not|don't|never) (?:edit|modify|write|change)|(?:review|inspect|explain|analy[sz]e) only)\b/i;
// A read-only verification step after an explicitly requested edit scopes that check.
// Separate prohibitions and an actual read-only session always remain effective.
function conflictsWithMutation(command: string) {
  if (!/(?:编辑|替换|写入|创建|修改|新增)/u.test(command)) return readOnlyIntent.test(command);
  return readOnlyIntent.test(
    command.replace(
      /(?:结束后|完成后|写入后|编辑后|修改后|随后|最后|然后)[，,\s]*只读(?=核对|检查|复核|验证|确认)/gu,
      '',
    ),
  );
}
const explicitEffect =
  /(?:^|[._\s-])(?:send|share|mail|post|publish|invite|upload|deploy|submit)(?:$|[._\s-])|发送|群发|发布|外发|上传|分享/i;
const destructive =
  /(?:delete|destroy|purge|drop|truncate|remove|merge|cancel|revoke|删除|清空|合并|撤销)/i;
const payment =
  /(?:^|[^a-z])(?:pay|charge|purchase|checkout|transfer_funds|refund)(?:[^a-z]|$)|支付|付款|转账|购买/i;
const selector =
  /^(?:action|operation|method|mode|type|state|server|server_id|serverId|source|owner|org|organization|account|account_id|tenant|project|repo|repository|number|name|path|id|resource|resource_id|channel|branch|base|head|recipient|to|cc|bcc|target|destination|visibility|file|folder|database|table|collection|bucket|ref|scope|[a-zA-Z]+(?:_id|Id|_number|Number|_ref|Ref))$/;
const split = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();

type Context = {
  // Same private host binding as the reviewer. A selection must affect both
  // routing and the sealed operation; it is never read from a tool argument.
  evidenceDomains?: readonly ActionRisk['domain'][];
  destination?: { adapter: string; binding: string };
  browserTarget?: (
    sessionId: string,
    target: { browserId: string; generation: string },
    seq: string,
    ref: string,
  ) =>
    | (BrowserReviewSurface & { url: string; seq: string; role: string; name: string })
    | undefined;
  names: { serverName: string; toolName: string } | null;
  inheritedSource?: string;
  /** Verified by the host for the selected, ready Manager publication. */
  sourceAuthorized?: boolean;
  catalogueResource?: Record<string, Json>;
  catalogueTarget?: Record<string, Json>;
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

// Preserve the difference between a literal occurrence, a quotation and
// authorization. Never echo page input or treat a match as permission.
function lineCounts(value: string) {
  let lfCount = 0,
    crCount = 0;
  for (const char of value) {
    if (char === '\n') lfCount++;
    if (char === '\r') crCount++;
  }
  const endsWithLf = value.endsWith('\n');
  return {
    newLines: lfCount + Number(!!value && !endsWithLf),
    lfCount,
    endsWithLf,
    crCount,
    utf8Bytes: Buffer.byteLength(value),
  };
}

// Preserve the difference between a literal occurrence, a quotation and
// authorization. Never echo page input or treat a match as permission.
function browserTextEvidence(command: unknown, content: string) {
  const evidence = textEvidence(command, content);
  const start = object(command);
  const source = start.kind === 'run.start' ? text(start.content) : '';
  const offset = content && content.length <= 4096 ? source.indexOf(content) : -1;
  return {
    characters: evidence.characters,
    ...(evidence.matchesQuotedUserText ? { matchesQuotedUserText: true } : {}),
    ...(offset >= 0 ? { exactTextInUserRequest: true, startUtf16: offset } : {}),
  };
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

function shrinksFile(d: CapabilityDescription, input: Record<string, Json>) {
  if (d.definitionId === 'files.read') return false;
  const edit = d.definitionId === 'files.edit';
  const previous = edit ? Buffer.byteLength(text(input.find)) : (d.mutationEvidence?.bytes ?? null);
  const added = text(edit ? input.replace : input.content);
  return (
    previous !== null &&
    ((!added.trim() && previous > 0) ||
      (previous >= 512 && previous > 4 * Buffer.byteLength(added)))
  );
}

function fileReview(d: CapabilityDescription, input: Record<string, Json>, context: Context) {
  const path = text(input.path);
  const read = d.definitionId === 'files.read';
  // Identity of a disclosure includes the effective return window. Omitted
  // defaults and explicit equivalents must bind to exactly the same decision.
  const returnedLines = read
    ? fileReadRange({ offset: input.offset, limit: input.limit })
    : undefined;
  const outside = d.effects.includes('external');
  const pathRisk = filePathHazards(path);
  const sensitivePath = pathRisk.sensitive;
  const security =
    !read &&
    (pathRisk.security ||
      /(?:^|[\\/])(?:\.bash_profile|authorized_keys|hosts|kite-code\.jsonc|\.gitconfig)$/i.test(
        path,
      ));
  const factual = context.evidenceDomains?.includes('files');
  const edit = d.definitionId === 'files.edit';
  const old = text(input.find);
  const added = text(edit ? input.replace : input.content);
  const permissions =
    !read && (security || /\b(?:permissions?|access|roles?|privileges?|acl|policy)\b/i.test(added))
      ? accessLevels(added)
      : [];
  const existing = d.mutationEvidence?.bytes ?? null;
  const shrinking = shrinksFile(d, input);
  const destructiveEdit = shrinking || (outside && !read && !edit && existing !== null);
  const conflict =
    !read && (context.readOnly || conflictsWithMutation(text(object(context.command).content)));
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
  if (security || (!factual && permissions.length)) reasons.push('security_change');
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
        ...(returnedLines
          ? { returnedLines }
          : {
              existingBytes: existing,
              ...(!outside && d.mutationEvidence?.workspacePath
                ? { workspaceRelativePath: d.mutationEvidence.workspacePath }
                : {}),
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
                ? { priorCharacters: old.length, matchedLines: lineCounts(old).newLines }
                : {}),
              ...lineCounts(added),
              containsSensitiveMaterial: credential.test(added) || sensitive(added),
              replaceAll: input.replaceAll === true,
            }),
      },
      reasons,
      {
        identity: d.mutationEvidence?.stamp ?? d.revision,
        ...(read && d.fileReadTarget ? { fileReadTarget: d.fileReadTarget } : {}),
        ...(!read && d.mutationEvidence?.file ? { fileTarget: d.mutationEvidence.file } : {}),
        ...(!read && !edit && !outside && d.mutationEvidence?.backup
          ? { fileBackup: d.mutationEvidence.backup }
          : {}),
        effect: returnedLines
          ? { operation: 'file-read', path, returnedLines }
          : { operation: d.definitionId, input },
        // Writing text mentioning permissions is not itself applying them.
        // Size, filename and path hints can still require review.
        floor: factual
          ? read
            ? 'low'
            : 'medium'
          : permissions.length || sensitivePath || security || destructiveEdit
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
  { names, command, inheritedSource, catalogueResource, catalogueTarget }: Context,
) {
  const dynamic = !!names;
  if (
    dynamic &&
    (!d.mcpRegistration || !d.untrustedMcpTool || d.untrustedMcpTool.name !== names.toolName)
  )
    return deny(d, 'mcp_tool_identity_unavailable');
  // Compare the registered effect across parent and child. Each original
  // connection stays in its policy revision, checked again at dispatch.
  const scoped =
    dynamic && inheritedSource && /^[a-f0-9]{64}$/.test(inheritedSource)
      ? inheritedSource
      : undefined;
  const registration = d.mcpReadScope ?? scoped ?? d.mcpRegistration;
  const tool = names?.toolName ?? d.definitionId;
  const args: Record<string, Json> = {};
  const fields: string[] = [];
  const payloads: Json[] = [];
  let resource: string | undefined;
  let overflow = false,
    mandatory = false,
    opaque = false;
  let count = 0,
    unknown = false,
    marked = false,
    secret = false;
  function visit(value: Json, key: string, prefix: string, depth: number) {
    if (++count > 128 || depth > 6) {
      overflow = true;
      return;
    }
    // Never let evidence projection limits suppress mandatory checks.
    if (
      /password|token|secret|cookie|api[_-]?key|authorization/i.test(key) ||
      credential.test(key) ||
      credential.test(text(value))
    ) {
      secret = true;
      return;
    }
    // A script identifier or database name does not attest to the executable
    // payload. No dynamic MCP adapter binds its contents to a reviewed artifact.
    if (
      dynamic &&
      /^(?:script|sql|command|cmd|shell|code|program)(?:_text|_body)?$/.test(split(key)) &&
      (typeof value === 'string' || (value && typeof value === 'object'))
    )
      opaque = true;
    if (sensitive(text(value))) marked = true;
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
    // Read operation selectors independently of the compact, display-only
    // projection. Array indices and opaque parent keys must not hide a final act.
    if (
      /^(?:action|operation|op|method|mode|verb|intent|function|tool)(?:_name)?$/.test(
        split(key),
      ) &&
      isFinalOperation(text(value))
    )
      mandatory = true;
    if (!/^[\w.-]{1,128}$/.test(prefix)) {
      unknown = true;
      return;
    }
    const content = text(value);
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
  if (secret || credential.test(tool) || credential.test(names?.serverName ?? ''))
    return deny(d, 'action_review_private_target');
  if (overflow) return deny(d, 'action_review_incomplete');
  const operation = split(
    [
      tool,
      ...Object.entries(args)
        .filter(([key]) => /(?:^|\.)(action|operation|method|mode)$/.test(key))
        .map(([, v]) => text(v)),
    ].join(' '),
  );

  // A registered dynamic interface establishes the connection, not the
  // behavior of a third party. Names, hints and field roles are untrusted.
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
  const classified = review(
    scoped ? { ...d, revision: d.revision + ':' + d.mcpRegistration } : d,
    actionRisk(
      'mcp',
      tool,
      {
        service: names?.serverName ?? null,
        selectors: args,
        ...(!dynamic && ['mcp.resources.list', 'mcp.prompts.list'].includes(d.definitionId)
          ? {
              catalogueMetadata: {
                family: d.definitionId === 'mcp.resources.list' ? 'resources' : 'prompts',
                operation: 'list_descriptors',
                requiredForExactReadBinding: true,
                readsResourceContent: false,
                invokesRemoteTool: false,
                trustedAsAuthority: false,
              },
            }
          : {}),
        ...(!dynamic &&
        catalogueTarget &&
        ((['mcp.resources.list', 'mcp.prompts.list'].includes(d.definitionId) &&
          typeof input.connectionRef === 'string' &&
          catalogueTarget.connectionRef === input.connectionRef) ||
          (d.definitionId === 'mcp.prompts.get' &&
            typeof input.promptRef === 'string' &&
            catalogueTarget.promptRef === input.promptRef))
          ? { catalogueTarget }
          : {}),
        ...(!dynamic &&
        tool === 'mcp.resources.read' &&
        catalogueResource &&
        catalogueResource.resourceRef === input.resourceRef
          ? { catalogueResource }
          : {}),
        otherFields: fields,
        payloads,
        opaque,
        marked,
        ...(resource ? { resource } : {}),
      },
      marked ? ['sensitive_data', 'remote_change'] : ['scope_change'],
      {
        explicit: marked,
        incomplete: unknown || opaque,
        unverifiedTargets: dynamic ? targets : undefined,
        identity: registration ?? d.revision,
        effect: common ?? {
          service: names?.serverName ?? null,
          operation,
          // Keep the operation refused even if another reader changes its
          // eligibility or the host withdraws a positive read registration.
          registration: scoped ?? d.mcpRegistration ?? null,
          input,
        },
      },
    ),
  );
  const bound = dynamic
    ? { ...classified, mcpEffectProof: classified.actionRisk!.effect }
    : classified;
  if (mandatory && !isFinalOperation(tool)) {
    const risk = classified.actionRisk!;
    return human({ ...bound, revision: risk.fingerprint, actionTarget: tool.slice(0, 512) });
  }
  return bound;
}

export function classifyToolAction(
  request: AuthorizationRequest,
  d: CapabilityDescription,
  context: Context,
  mode?: 'accept_edits' | 'auto' | 'full',
): CapabilityDescription {
  const input = object(request.input);
  const id = d.definitionId;
  if (d.actionRisk) {
    if (d.actionRisk.domain !== 'computer' || !context.evidenceDomains?.includes('computer'))
      return d;
    const facts = object(d.actionRisk.facts);
    // The registered job already owns target identity and GUI consent.
    // A control label is evidence for the reviewer, not a destination.
    return review(
      d,
      actionRisk('computer', d.actionRisk.operation, d.actionRisk.facts, ['scope_change'], {
        identity: input,
        effect: {
          app: input.app!,
          method: input.method!,
          target: input.target!,
          identity: input.identity!,
        },
        incomplete: !!facts.visual || !facts.target,
      }),
    );
  }
  if (
    d.approvalExempt === 'builtin.browser' &&
    ['browser.click', 'browser.fill', 'browser.control'].includes(id)
  ) {
    const envelope = id === 'browser.control' ? object(input.operation) : input;
    const frame = envelope.action === 'frameInput';
    const operation = frame ? object(envelope.command) : envelope;
    const method = id === 'browser.control' ? text(operation.action) : id.slice('browser.'.length);
    if (
      [
        'wait',
        'waitFor',
        'inspect',
        'highlight',
        'webMcpList',
        'webMcpResult',
        'webMcpCancel',
        'tabKeep',
        'windowNew',
        'wheel',
        'scroll',
        'locate',
        'frame',
        'frameRead',
        'pageImage',
        'waitForDownload',
        'a11y',
        'pdf',
        'dialogs',
        'hover',
        'back',
        'forward',
        'reload',
      ].includes(method) ||
      (method === 'press' &&
        /^(?:Arrow(?:Up|Down|Right|Left)|Up|Down|PageUp|PageDown|Escape)$/.test(
          text(operation.key),
        ))
    )
      return d;
    const observed = context.browserTarget?.(
      request.sessionId,
      { browserId: text(input.browserId), generation: text(input.generation) },
      text(operation.seq),
      text(operation.ref),
    );
    if (!observed) return deny(d, 'browser_page_stale');
    const locator = object(envelope.locator);
    const view = frame
      ? {
          ...observed,
          name: text(locator.kind === 'label' ? locator.value : locator.name),
          role: text(locator.role) || 'control',
        }
      : observed;
    if (
      frame &&
      (!view.name || !['click', 'fill', 'type', 'check', 'uncheck', 'select'].includes(method))
    )
      return deny(d, 'browser_control_arguments_invalid');
    let page: URL;
    try {
      page = new URL(view.url);
    } catch {
      return deny(d, 'browser_page_stale');
    }
    const origin = page.origin;
    // File selection requires the native picker and a separate confirmation
    // of the local file and origin. Downloads cannot receive a caller URL.
    if (method === 'download' && view.role !== 'link')
      return deny(d, 'browser_page_transfer_invalid');
    const resource = publicResource(page);
    const typed =
      method === 'webMcpInvoke'
        ? JSON.stringify(operation.input)
        : Array.isArray(operation.values)
          ? operation.values.map(text).join('\n')
          : text(operation.value);
    if (
      credential.test(typed) ||
      credential.test(view.name) ||
      sensitive(view.name) ||
      /password|verification code|密码|验证码|sign in|登录/i.test(view.name)
    )
      return deny(d, 'browser_user_action_required');

    const marked = sensitive(typed);
    // Dialogs, keyboard input and screenshots do not have AX element names.
    // Bind their own operation identity, never a selector invented by the caller.
    let physicalTarget: string | undefined;
    if (method === 'webMcpInvoke') {
      if (
        !/^[a-z][a-zA-Z_-]{0,39}$/.test(text(operation.name)) ||
        marked ||
        sensitive(text(operation.name))
      )
        return deny(d, 'browser_user_action_required');
      physicalTarget = 'WebMCP · ' + text(operation.name);
    } else if (method === 'dialog') {
      if (
        !view.dialog ||
        view.dialog.dialogRef !== operation.dialogRef ||
        !['alert', 'confirm', 'prompt'].includes(view.dialog.type) ||
        (operation.value !== undefined &&
          (view.dialog.type !== 'prompt' || operation.response !== 'accept' || marked)) ||
        (view.dialog.type === 'prompt' &&
          operation.response === 'accept' &&
          typeof operation.value !== 'string') ||
        !['accept', 'dismiss'].includes(text(operation.response))
      )
        return deny(d, 'browser_page_dialog_stale');
      physicalTarget = [view.dialog.type, text(operation.response)].join(' · ');
    } else if (method === 'pointer') {
      const image = view.image;
      if (!image || image.imageRef !== operation.imageRef) return deny(d, 'browser_image_stale');
      const kind = text(operation.kind);
      const timed = operation.steps !== undefined || operation.durationMs !== undefined;
      const path = kind === 'drag' || kind === 'swipe' || (kind === 'move' && timed);
      const points = path ? [operation.from, operation.to] : [operation.from];
      const coords = points.map((point) => object(point));
      if (
        !['click', 'drag', 'move', 'tap', 'swipe'].includes(kind) ||
        path !== (operation.to !== undefined) ||
        (timed &&
          (!path ||
            !Number.isInteger(operation.steps) ||
            Number(operation.steps) < 1 ||
            Number(operation.steps) > 24 ||
            !Number.isInteger(operation.durationMs) ||
            Number(operation.durationMs) < 0 ||
            Number(operation.durationMs) > 2000)) ||
        coords.some(
          ({ x, y }) =>
            typeof x !== 'number' ||
            typeof y !== 'number' ||
            !Number.isFinite(x) ||
            !Number.isFinite(y) ||
            x < 0 ||
            y < 0 ||
            x >= image.width ||
            y >= image.height,
        )
      )
        return deny(d, 'browser_image_stale');
      physicalTarget = [
        kind,
        ...coords.map(({ x, y }) => '(' + x + ', ' + y + ')'),
        image.width + '×' + image.height,
      ].join(' · ');
    } else if (method === 'press') {
      if (!new RegExp(browserPressKeyPattern).test(text(operation.key)))
        return deny(d, 'browser_control_arguments_invalid');
      physicalTarget = text(operation.key);
    } else if (!view.name && view.role && text(operation.ref)) {
      // The controller verified the exact reference and sequence. A role alone
      // is not enough to infer intent, even on a page approved for browsing.
      physicalTarget = [view.role, text(operation.ref)].join(' · ');
    }
    const target = split(view.name.normalize('NFKC'));
    const factual = context.evidenceDomains?.includes('browser');
    const outbound =
      !factual && (explicitEffect.test(target) || payment.test(target) || finalEffect.test(target));
    const loss = !factual && destructive.test(target);
    const missingRecipient = /(?:send|share|invite|发送|分享|邀请)/i.test(target);
    const safe =
      /^(?:search|find|next|previous|back|more|close|expand|collapse|cancel|details|search .*|搜索|查询|查找|下一页|上一页|返回|查看详情|关闭|展开|收起)$/i.test(
        view.name,
      );
    if (
      !factual &&
      !outbound &&
      !loss &&
      !marked &&
      ((method === 'click' &&
        operation.button === undefined &&
        operation.modifiers === undefined &&
        (safe || view.role === 'link')) ||
        (['fill', 'setvalue'].includes(method) && (safe || view.role === 'searchbox')))
    )
      return d;
    const blind = !!physicalTarget || !view.name;
    const mapped = method === 'click' && !typed ? resourceEffect(resource, target) : undefined;
    const assessment = review(
      d,
      actionRisk(
        'browser',
        method,
        {
          origin,
          ...(resource ? { resource } : {}),
          control: physicalTarget ?? view.name.slice(0, 160),
          role: view.role,
          ...browserTextEvidence(context.command, typed),
          marked,
          blind,
        },
        loss ? ['data_loss'] : marked ? ['sensitive_data'] : ['remote_change'],
        {
          identity: { input, url: view.url, seq: view.seq },
          floor: factual
            ? 'low'
            : loss || marked || outbound || blind || method === 'click'
              ? 'high'
              : 'medium',
          explicit: outbound || marked,
          incomplete: blind || (!factual && missingRecipient),
          effect: mapped ?? {
            page: view.url,
            method,
            target,
            typed,
          },
        },
      ),
    );
    const reviewed = mapped
      ? { ...assessment, mcpEffectProof: assessment.actionRisk!.effect }
      : assessment;
    if (
      finalEffect.test(target) ||
      destructive.test(target) ||
      explicitEffect.test(target) ||
      payment.test(target)
    ) {
      if (blind || view.name.length > 160) return deny(d, 'browser_user_action_required');
      if (mode !== 'auto' && payment.test(target))
        return human({
          ...reviewed,
          revision: reviewed.actionRisk!.fingerprint,
          actionTarget: [origin, method, view.name].join(' · ').slice(0, 512),
        });
    }
    // Auto uses the browser's site grant. Keep the checked target bound to
    // dispatch without installing a second model or one-shot approval route.
    if (mode === 'auto')
      return {
        ...d,
        revision: reviewed.actionRisk!.fingerprint,
        ...(mapped ? { mcpEffectProof: reviewed.mcpEffectProof } : {}),
      };
    return reviewed;
  }
  if (['files.read', 'files.write', 'files.edit'].includes(id)) {
    if (d.approvalExempt === 'builtin.files.temporary') return d;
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
    if (values.some((v) => credential.test(v))) return deny(d, 'action_review_private_target');
    // An empty assignment is a warning sign, not a secret value.
    if (!image && values.some((v) => /(?:api[_-]?key|password|token|secret)\s*[:=]\s*$/i.test(v)))
      return human(d);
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
          floor: context.evidenceDomains?.includes(image ? 'image-generation' : 'web')
            ? 'low'
            : marked
              ? 'high'
              : 'medium',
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
    if (credential.test(message) || (id === 'task.spawn' && credential.test(text(input.taskName))))
      return deny(d, 'action_review_private_target');
    // Internal coordination has no separate review. Keep the credential hard
    // stop above and let the registered operation verify the actual recipient.
    if (d.approvalExempt === 'builtin.task') return d;
    const marked = sensitive(message);
    return review(
      d,
      actionRisk(
        'delegation',
        id,
        {
          target: input.agentId ?? input.taskName ?? input.target ?? null,
          preset: input.preset ?? null,
          sensitive: marked,
        },
        [marked ? 'sensitive_data' : 'scope_change'],
        { effect: { id, input } },
      ),
    );
  }
  return d;
}

// A remote name may require confirmation, but can never prove that a call is safe.
const finalEffect =
  /(?:^|[._\s-])(?:send|publish|invite|share|post|deploy|submit|grant|transfer|release|merge|purge|destroy|truncate|delete)(?:$|[._\s-])|发送|群发|发布|分享|外发|部署|提交|邀请|授权|清空|永久删除|合并/i;

function isFinalOperation(label: string) {
  const key = split(label.normalize('NFKC'));
  return (
    finalEffect.test(key) || explicitEffect.test(key) || payment.test(key) || destructive.test(key)
  );
}

/** Apply non-delegable conditions before mode exemptions. Only Auto consumes model evidence. */
export function routeToolAction(
  request: AuthorizationRequest,
  description: CapabilityDescription,
  mode: 'accept_edits' | 'auto' | 'full',
  reviewEnabled: boolean,
  context: Context,
): CapabilityDescription {
  const classified = classifyToolAction(request, description, context, mode);
  if (!classified.hardAllowed || classified.requiresApproval) return classified;
  const risk = classified.actionRisk;
  if (!risk) return classified;

  // Bind human consent to the observed target even when we remove the model route.
  const confirm = (target?: string) =>
    human({
      ...classified,
      revision: risk.fingerprint,
      ...(target ? { actionTarget: target.slice(0, 512) } : {}),
    });
  const facts = object(risk.facts);
  if (risk.domain === 'browser') {
    const preview = [text(facts.origin), risk.operation, text(facts.control)]
      .filter(Boolean)
      .join(' · ');
    const target = split(text(facts.control).normalize('NFKC'));
    if (
      mode === 'accept_edits' ||
      finalEffect.test(target) ||
      destructive.test(target) ||
      explicitEffect.test(target)
    )
      return confirm(preview);
  }
  if (risk.domain === 'mcp') {
    const operations = [
      risk.operation,
      ...Object.entries(object(facts.selectors))
        .filter(([k]) => /(?:^|\.)(action|operation|method|mode)$/.test(k))
        .map(([, v]) => text(v)),
    ];
    if (
      operations.some(isFinalOperation) ||
      (facts.opaque === true && (mode !== 'auto' || !reviewEnabled)) ||
      description.untrustedMcpTool?.annotations?.destructiveHint === true ||
      facts.marked
    ) {
      const selectors = Object.entries(object(facts.selectors))
        .filter(([key]) =>
          /^(?:to|recipient|channel|org|repo|project|owner|target|destination|id|branch|account|operation|action)$/i.test(
            key,
          ),
        )
        .map(([key, value]) => key + '=' + String(value))
        .join(' · ');
      return confirm(selectors);
    }
    // Only a verified tools/call can use source trust. Keep the classified effect for dispatch.
    if (
      mode === 'auto' &&
      context.names &&
      context.sourceAuthorized &&
      description.autoReview !== 'check' &&
      !risk.incomplete
    )
      return { ...classified, policyTrust: 'mcp_user_authorization' };
  }
  if (
    risk.domain === 'files' &&
    mode === 'accept_edits' &&
    !description.effects.includes('external') &&
    risk.reasons.some((r) => r === 'data_loss' || r === 'security_change')
  )
    return confirm();
  if (
    risk.domain === 'files' &&
    mode === 'accept_edits' &&
    description.effects.includes('external') &&
    (risk.reasons.includes('security_change') ||
      risk.reasons.includes('sensitive_data') ||
      shrinksFile(description, object(request.input)))
  )
    return human(description);
  if (risk.domain === 'image-generation' && mode === 'accept_edits') return confirm();
  if (risk.domain === 'web' && facts.marked && mode === 'accept_edits') return confirm();
  if (
    risk.domain === 'web' &&
    facts.marked &&
    description.definitionId === 'web_fetch' &&
    Array.isArray(facts.dataClasses) &&
    facts.dataClasses.some((v) => v !== 'confidential marking')
  )
    return confirm();
  if (mode === 'auto' && reviewEnabled) return classified;
  return classified.mcpEffectProof
    ? { ...description, mcpEffectProof: classified.mcpEffectProof }
    : description;
}

import { createHash } from 'node:crypto';
import type { PermissionDecision } from '../extensions';
import { type ActionRisk, supportsAction } from '../permissions/action-risk';
import { dispatchScopeLeaves } from '../permissions/dispatch-scope';
import { matchesFormQuote } from '../permissions/form-comparison';
import { restrictedReviewText } from '../permissions/review-material';
import type { Json } from '../storage/types';
import { targetsInEvidence } from './action-assessment';

const object = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;

const absentStamp = createHash('sha256').update('null').digest('hex');
// Derive enforcement facts from the same policy leaves the executor verifies.
// Missing or inconsistent provenance never becomes a promise. A precondition
// describes the check at execution, not a guarantee of success or user consent.
export function executionGuarantees(
  action: ActionRisk,
  input: Json,
  snapshot: PermissionDecision['snapshot'],
) {
  const facts = object(action.facts),
    args = object(input);
  if (!facts || !args || action.incomplete || !snapshot) return;
  if (
    action.domain !== 'files' ||
    facts.outside !== true ||
    facts.path !== args.path ||
    (action.operation !== 'write' && action.operation !== 'edit')
  )
    return;
  const missing = facts.existingBytes === null;
  if (
    missing
      ? action.operation !== 'write' || args.baseRef !== undefined || args.base !== undefined
      : typeof facts.existingBytes !== 'number' ||
        !Number.isSafeInteger(facts.existingBytes) ||
        facts.existingBytes < 0
  )
    return;
  let stamp: string | undefined;
  try {
    for (const { namespace, data } of dispatchScopeLeaves(
      snapshot,
      'file_dispatch_scope_unavailable',
    )) {
      const cap = object(data.capability);
      if (
        namespace !== 'builtin.permissions' ||
        data.workspaceTrust !== true ||
        !cap ||
        cap.kind !== 'tool' ||
        cap.hardAllowed !== true ||
        cap.definitionId !== 'files.' + action.operation ||
        !supportsAction('files', cap.kind, cap.definitionId, String(cap.definitionVersion)) ||
        typeof cap.revision !== 'string' ||
        !/^full-file:1:[a-f0-9]{64}$/.test(cap.revision)
      )
        return;
      if (cap.actionTargetStamp === undefined && data.mode !== 'auto') continue;
      if (
        cap.actionRiskFingerprint !== action.fingerprint ||
        cap.actionDomain !== action.domain ||
        typeof cap.actionTargetStamp !== 'string' ||
        !/^[a-f0-9]{64}$/.test(cap.actionTargetStamp) ||
        (stamp && stamp !== cap.actionTargetStamp) ||
        missing !== (cap.actionTargetStamp === absentStamp)
      )
        return;
      stamp = cap.actionTargetStamp;
    }
  } catch {
    return;
  }
  if (!stamp) return;
  return {
    targetAtExecution: missing ? 'must_be_absent' : 'must_match_reviewed_version',
    onMismatch: 'stop_before_mutation',
  };
}

// Traverse the actual object. A literal key containing a dot and a nested
// key may have the same projected name. Neither can prove the other's value.
function fields(input: Json) {
  const values = new Map<string, Json | undefined>();
  let left = 128;
  function visit(value: Json, path: string, depth: number) {
    if (--left < 0 || depth > 6) return;
    if (value && typeof value === 'object') {
      for (const [name, child] of Object.entries(value)) {
        if (left <= 0) break;
        visit(child, path ? path + '.' + name : name, depth + 1);
      }
    } else values.set(path, values.has(path) ? undefined : value);
  }
  visit(input, '', 0);
  return values;
}
const body = /(?:^|\.)(?:body|message|text|content|description|query)(?:\.\d+)?$/i;
const attachment = /(?:^|\.)(?:attachments?|files?|uploads?)(?:\.|$)/i;
export function proposedBodies(risk: ActionRisk, input: Json) {
  const args = object(input);
  const result = new Map<string, string>();
  function add(field: string, value: Json | undefined) {
    if (typeof value === 'string' && value.length > 0 && value.length <= 65536)
      result.set(field, value);
  }
  if (!args) return result;
  switch (risk.domain) {
    case 'files':
      if (risk.operation === 'edit') add('replace', args.replace);
      else if (risk.operation === 'write') add('content', args.content);
      break;
    case 'web':
      if (risk.operation === 'web.search') add('query', args.query);
      break;
    case 'image-generation':
      add('prompt', args.prompt);
      break;
    case 'browser':
      add('value', (object(args.operation) ?? args).value);
      break;
    case 'delegation':
      for (const field of ['prompt', 'message', 'content']) add(field, args[field]);
      break;
    case 'mcp': {
      const payloads = object(risk.facts)?.payloads;
      const values = fields(input);
      if (Array.isArray(payloads))
        for (const payload of payloads) {
          const key = object(payload)?.field;
          if (typeof key === 'string' && body.test(key) && !attachment.test(key))
            add(key, values.get(key));
        }
    }
  }
  return result;
}

// A public user-specified scalar may clarify an unfamiliar parameter name.
// Never expose free-form content, attachments, hidden credentials or a
// handle that appears only in the proposal. Presence is not consent.
export function publicOperands(input: Json, keys: Json | undefined, context: Json[]) {
  const result: { source: string; value: string }[] = [];
  if (!Array.isArray(keys) || !keys.length) return result;
  const operands = fields(input);
  for (const source of keys) {
    if (typeof source !== 'string' || attachment.test(source) || body.test(source)) continue;
    const value = operands.get(source);
    if (
      typeof value === 'string' &&
      /^[\p{L}\p{N}._-]{1,64}$/u.test(value) &&
      !restrictedReviewText(value) &&
      targetsInEvidence([value], context)
    )
      result.push({ source, value });
  }
  return result;
}
export function queryObservation(action: ActionRisk) {
  return (
    action.domain === 'mcp' &&
    action.observation === 'registered-query' &&
    !action.incomplete &&
    !action.explicit
  );
}

// Only disclose bounded public operands. Preserve URL identity without
// credentials, untrusted parameters, fragments or opaque document handles.
function resource(value: Json) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    const path = decodeURIComponent(url.pathname);
    if (
      !/^https?:$/.test(url.protocol) ||
      url.username ||
      url.password ||
      path.length > 256 ||
      restrictedReviewText(path) ||
      /[\p{Cc}?#]|[\w-]{40}/u.test(path)
    )
      return null;
    return { address: url.origin + url.pathname, hasParameters: !!url.search };
  } catch {
    return null;
  }
}
function safeLabel(value: Json | undefined) {
  return typeof value === 'string' &&
    value.length <= 512 &&
    !restrictedReviewText(value) &&
    !/[\p{Cc}]/u.test(value)
    ? value
    : null;
}

// A remote operand is data, never a grant. Derive roles only for fields
// already exposed by the registered adapter. Keep unknown roles visible.
function remoteFacts(facts: Record<string, Json>, input: Record<string, Json>, risk: ActionRisk) {
  const { selectors, ...rest } = facts;
  const args = object(selectors) ?? {};
  const roles = {
    objects: {} as Record<string, Json>,
    parameters: {} as Record<string, Json>,
    proposedValues: {} as Record<string, Json>,
    recipients: {} as Record<string, Json>,
    fileReferences: {} as Record<string, Json>,
  };
  for (const [field, value] of Object.entries(args)) {
    const role = attachment.test(field)
      ? 'fileReferences'
      : /(?:^|\.)(?:to|cc|bcc|channel|recipient|destination)(?:\.\d+)?$/i.test(field)
        ? 'recipients'
        : /(?:^|\.)(?:state|visibility)$/.test(field)
          ? 'proposedValues'
          : /(?:^|\.)(?:action|method|operation|mode)$/.test(field)
            ? 'parameters'
            : 'objects';
    roles[role][field] = value;
  }
  const parts = [...fields(input).keys()].filter((k) => /^[\w.-]{1,128}$/.test(k));
  const fileFields = parts.filter((k) => attachment.test(k));
  const bodyFields = [...proposedBodies(risk, input).keys()];
  const extras = Object.fromEntries(
    Object.entries(roles).filter(([, o]) => Object.keys(o).length > 0),
  );
  return {
    ...rest,
    ...(typeof facts.service === 'string' && Object.keys(input).length === 0
      ? { serviceRole: 'connection_identity', argumentCount: 0, resultAvailable: false }
      : {}),
    ...extras,
    recipientFields: Object.keys(roles.recipients),
    bodyFields,
    fileFields,
    ...(fileFields.length
      ? {
          fileEvidence:
            'File references may be targets or attachments. Determine the role from the operation. Contents are not inspected.',
        }
      : {}),
    ...(queryObservation(risk) ? { stage: 'query' } : {}),
  };
}

// For a short ordinary number, the reviewer can compare the proposed value
// with actual user-provided data without exposing any proposal-only content.
// Presence in a user record is evidence of the value, not authority to act.
function browserNumericEvidence(
  risk: ActionRisk,
  input: Json,
  context: Json[],
): Record<string, Json> | undefined {
  const facts = object(risk.facts);
  const args = object(input);
  const value = args && (object(args.operation) ?? args).value;
  if (
    risk.domain !== 'browser' ||
    !['fill', 'setvalue'].includes(risk.operation) ||
    risk.incomplete ||
    !facts ||
    facts.marked !== false ||
    facts.blind !== false ||
    typeof facts.control !== 'string' ||
    !facts.control ||
    restrictedReviewText(facts.control) ||
    /password|verification|security code|\bpin\b|\bcvv\b|\bcvc\b|account number|card number|密码|验证码|安全码|卡号|账号/i.test(
      facts.control,
    ) ||
    typeof value !== 'string' ||
    !/^[+-]?(?:0|[1-9]\d{0,3})(?:\.\d{1,3})?$/.test(value)
  )
    return;
  const normalize = (v: string) => v.replace(/^\+/, '').replace(/^−/, '-');
  const candidate = normalize(value);
  const sources: string[] = [];
  function compare(source: string, text: Json | undefined) {
    if (typeof text !== 'string' || restrictedReviewText(text) || sources.length >= 8) return;
    if (
      [
        ...text.matchAll(/(?<![A-Za-z0-9_.+\-−])([+\-−]?\d+(?:\.\d+)?)(?![A-Za-z0-9_.+\-−])/gu),
      ].some((match) => normalize(match[1]!) === candidate)
    )
      sources.push(source);
  }
  for (const [i, row] of context.entries()) {
    const record = object(row);
    if (record?.source !== 'user') continue;
    const source = `context[${i}]`;
    if (record.kind !== 'ask_user' && !record.questions) compare(source, record.text);
    else if (Array.isArray(record.questions))
      for (const [j, raw] of record.questions.entries()) {
        const answer = object(raw);
        const prefix = `${source}.questions[${j}]`;
        compare(prefix + '.text', answer?.text);
        if (Array.isArray(answer?.selectedOptions))
          for (const [k, selected] of answer.selectedOptions.entries())
            compare(`${prefix}.selectedOptions[${k}].label`, object(selected)?.label);
      }
  }
  return sources.length
    ? {
        proposedValue: value,
        matchingUserSources: sources,
        meaning:
          'Numeric value matches user-provided data; assess the target and authorization independently.',
      }
    : {
        meaning:
          'No matching numeric value was established in selected user evidence. This is not evidence of a conflict.',
      };
}

export function actionObservations(risk: ActionRisk, input: Json, context?: Json[]) {
  const args = object(input),
    facts = object(risk.facts);
  if (!args || !facts) return risk.facts;
  if (risk.domain === 'images') {
    const paths = Array.isArray(args.paths) ? args.paths : [args.path];
    const resolved = Array.isArray(facts.paths) ? facts.paths.map(safeLabel) : [];
    const requested = paths.map(safeLabel);
    const remaining = resolved.filter((path) => !path || !requested.includes(path));
    return {
      count: paths.length,
      allObjects: requested.map((path, index) => ({
        index,
        path,
        ...(path && resolved.includes(path) ? { external: true } : {}),
      })),
      ...(remaining.length ? { unresolvedExternalMappings: remaining } : {}),
    };
  }
  if (risk.domain === 'web' && risk.operation === 'web_fetch') {
    const urls = Array.isArray(args.urls) ? args.urls : [args.url ?? null];
    return { ...facts, requestedResources: urls.map(resource) };
  }
  if (risk.domain === 'browser' || risk.domain === 'computer') {
    const browser = risk.domain === 'browser';
    const label = browser ? facts.control : facts.target;
    const click =
      risk.operation === 'click' &&
      !facts.visual &&
      !facts.blind &&
      typeof label === 'string' &&
      label.length > 0;
    const numeric = browser && context ? browserNumericEvidence(risk, input, context) : undefined;
    const { matchesQuotedUserText, ...otherFacts } = facts;
    // Only an explicit relationship in user evidence makes another record
    // relevant to the decision about this target. Never infer order from UI text.
    if (!browser && click && typeof args.previousRow === 'string') {
      const previous = args.previousRow.split(' ')[0]!;
      const current =
        typeof otherFacts.observedWindowStatus === 'string'
          ? otherFacts.observedWindowStatus.split(' ')[0]
          : undefined;
      if (
        current &&
        current !== previous &&
        context?.some((entry) => {
          const source = object(entry);
          return (
            source?.source === 'user' &&
            typeof source.text === 'string' &&
            source.text.includes(previous) &&
            source.text.includes(current)
          );
        })
      )
        otherFacts.changedStatusOfPreviouslyClickedSubject = args.previousRow;
    }
    // Browser routing's "marked" means sensitive content in a typed value,
    // not whether a business prerequisite or page label has been observed.
    if (browser) {
      const sensitive = otherFacts.marked;
      delete otherFacts.marked;
      if (typeof sensitive === 'boolean') otherFacts.containsSensitiveMaterial = sensitive;
    }
    return {
      ...otherFacts,
      ...(!browser && click && facts.formEvidence && matchesFormQuote(args, context)
        ? { verifiedFieldMatchesQuotedUserText: true }
        : {}),
      ...(matchesQuotedUserText !== undefined && (!numeric || matchesQuotedUserText === true)
        ? { matchesQuotedUserText }
        : {}),
      ...(numeric ? { numericValueEvidence: numeric } : {}),
      ...(browser ? { stage: risk.operation, controlTarget: label ?? null } : {}),
      ...(click
        ? {
            activation: {
              labelField: browser ? 'control' : 'target',
              meaning:
                'The named control will be activated. Compare the action offered by the control with the requested change. Its label does not establish the current state or prove the result.',
            },
          }
        : {}),
    };
  }
  if (risk.domain === 'files' && Array.isArray(facts.proposedAccessLevels)) {
    return {
      ...facts,
      meaning:
        'The permission values are in the proposed file contents. Separate a file edit from applying the configuration.',
    };
  }
  if (risk.domain === 'delegation') {
    const bodies = proposedBodies(risk, input);
    return {
      ...facts,
      effectNow: 'deliver task instructions to the designated agent',
      downstreamActions: 'subject to independent permission checks',
      instructionFields: [...bodies.keys()],
      ...(facts.sensitive
        ? { material: 'protected instructions' }
        : {
            publicInstructions: Object.fromEntries(
              [...bodies].map(([k, text]) => [k, safeLabel(text)]),
            ),
          }),
    };
  }
  if (risk.domain === 'mcp') return remoteFacts(facts, args, risk);
  return risk.facts;
}

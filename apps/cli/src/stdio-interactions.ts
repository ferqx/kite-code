import {
  approvalPolicy,
  type Interaction,
  mcpApprovalIdentity,
  readApprovalOptions,
} from '@kite-ai/client';
import type { CLIOptions } from './index';

/** A finite input port; native stdin is chosen only by this CLI adapter. */
export interface StdioInput {
  readonly isTTY?: boolean;
  readonly readableEnded: boolean;
  readonly destroyed: boolean;
  on(event: 'data', listener: (chunk: unknown) => void): unknown;
  once(event: 'end' | 'error', listener: () => void): unknown;
  off(event: 'data', listener: (chunk: unknown) => void): unknown;
  off(event: 'end' | 'error', listener: () => void): unknown;
  resume(): unknown;
  pause(): unknown;
}

export interface StdioInteractionOptions {
  /** Explicit opt-in. The adapter never opens stdin merely by importing CLI. */
  readonly input?: StdioInput;
  /** Diagnostic/prompt destination; defaults to stderr, separate from command output. */
  readonly write?: (text: string) => void;
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
/** Check every branch before matching: an unsupported branch is not a nonmatch. */
function supportsQuestion(schema: unknown, depth = 0): schema is Record<string, unknown> {
  if (
    !record(schema) ||
    depth > 16 ||
    Object.keys(schema).some(
      (key) =>
        ![
          'type',
          'title',
          'description',
          'enum',
          'const',
          'oneOf',
          'anyOf',
          'pattern',
          'properties',
          'required',
          'additionalProperties',
          'items',
          'minLength',
          'maxLength',
          'minimum',
          'maximum',
          'minItems',
          'maxItems',
          'uniqueItems',
        ].includes(key),
    )
  )
    return false;
  if (
    schema.type !== undefined &&
    (typeof schema.type !== 'string' ||
      !['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'].includes(schema.type))
  )
    return false;
  for (const key of ['title', 'description'])
    if (schema[key] !== undefined && typeof schema[key] !== 'string') return false;
  if (schema.pattern !== undefined && schema.pattern !== '\\S') return false;
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || !schema.enum.length))
    return false;
  for (const key of ['minLength', 'maxLength', 'minItems', 'maxItems']) {
    const limit = schema[key];
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0))
      return false;
  }
  for (const key of ['minimum', 'maximum'])
    if (
      schema[key] !== undefined &&
      (typeof schema[key] !== 'number' || !Number.isFinite(schema[key]))
    )
      return false;
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean')
    return false;
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) ||
      schema.required.some((key) => typeof key !== 'string' || key === '__proto__') ||
      new Set(schema.required).size !== schema.required.length)
  )
    return false;
  if (schema.properties !== undefined) {
    if (
      !record(schema.properties) ||
      Object.hasOwn(schema.properties, '__proto__') ||
      Object.keys(schema.properties).length > 64 ||
      !Object.values(schema.properties).every((child) => supportsQuestion(child, depth + 1))
    )
      return false;
  }
  if (schema.items !== undefined && !supportsQuestion(schema.items, depth + 1)) return false;
  for (const key of ['oneOf', 'anyOf']) {
    const branches = schema[key];
    if (
      branches !== undefined &&
      (!Array.isArray(branches) ||
        !branches.length ||
        !branches.every((branch) => supportsQuestion(branch, depth + 1)))
    )
      return false;
  }
  if (
    schema.type === undefined &&
    Object.keys(schema).some(
      (key) => !['title', 'description', 'enum', 'const', 'oneOf', 'anyOf'].includes(key),
    )
  )
    return false;
  if (schema.type === 'object' && schema.properties === undefined) return false;
  if (schema.type === 'array' && schema.items === undefined) return false;
  if (
    schema.uniqueItems !== undefined &&
    (schema.uniqueItems !== true ||
      schema.type !== 'array' ||
      typeof schema.maxItems !== 'number' ||
      schema.maxItems < 1 ||
      schema.maxItems > 32 ||
      !record(schema.items) ||
      schema.items.type !== 'string')
  )
    return false;
  return (
    schema.type !== undefined ||
    Object.hasOwn(schema, 'const') ||
    schema.oneOf !== undefined ||
    schema.anyOf !== undefined
  );
}
function sameJson(left: unknown, right: unknown): boolean {
  if (Array.isArray(left))
    return (
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameJson(item, right[index]))
    );
  if (record(left))
    return (
      record(right) &&
      Object.keys(left).length === Object.keys(right).length &&
      Object.entries(left).every(
        ([key, item]) => Object.hasOwn(right, key) && sameJson(item, right[key]),
      )
    );
  return left === right;
}
/** Deliberately finite form subset; unsupported schemas retain the pending card. */
function matchesQuestion(schema: Record<string, unknown>, value: unknown, depth = 0): boolean {
  if (depth > 16) return false;
  if (Object.hasOwn(schema, 'const') && !sameJson(schema.const, value)) return false;
  for (const key of ['oneOf', 'anyOf']) {
    const branches = schema[key];
    if (Array.isArray(branches)) {
      const matches = branches.filter((branch) => matchesQuestion(branch, value, depth + 1)).length;
      if (key === 'oneOf' ? matches !== 1 : matches === 0) return false;
    }
  }
  if (
    schema.enum !== undefined &&
    (!Array.isArray(schema.enum) || !schema.enum.some((item) => sameJson(item, value)))
  )
    return false;
  if (schema.type === 'object') {
    if (
      !record(value) ||
      !record(schema.properties) ||
      Object.keys(schema.properties).length > 64 ||
      (schema.additionalProperties !== undefined &&
        typeof schema.additionalProperties !== 'boolean')
    )
      return false;
    if (
      schema.required !== undefined &&
      (!Array.isArray(schema.required) ||
        schema.required.some((key) => typeof key !== 'string' || !Object.hasOwn(value, key)))
    )
      return false;
    const properties = schema.properties;
    return Object.entries(value).every(([key, item]) =>
      Object.hasOwn(properties, key)
        ? matchesQuestion(properties[key] as Record<string, unknown>, item, depth + 1)
        : schema.additionalProperties !== false,
    );
  }
  if (schema.type === 'array')
    return (
      Array.isArray(value) &&
      (schema.uniqueItems !== true || new Set(value).size === value.length) &&
      value.every((item) =>
        matchesQuestion(schema.items as Record<string, unknown>, item, depth + 1),
      ) &&
      (schema.minItems === undefined ||
        (typeof schema.minItems === 'number' && value.length >= schema.minItems)) &&
      (schema.maxItems === undefined ||
        (typeof schema.maxItems === 'number' && value.length <= schema.maxItems))
    );
  if (schema.type === 'string')
    return (
      typeof value === 'string' &&
      (schema.pattern === undefined || /\S/u.test(value)) &&
      (schema.minLength === undefined ||
        (typeof schema.minLength === 'number' && [...value].length >= schema.minLength)) &&
      (schema.maxLength === undefined ||
        (typeof schema.maxLength === 'number' && [...value].length <= schema.maxLength))
    );
  if (schema.type === 'boolean') return typeof value === 'boolean';
  if (schema.type === 'null') return value === null;
  if (schema.type === 'number' || schema.type === 'integer')
    return (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      (schema.type !== 'integer' || Number.isInteger(value)) &&
      (schema.minimum === undefined ||
        (typeof schema.minimum === 'number' && value >= schema.minimum)) &&
      (schema.maximum === undefined ||
        (typeof schema.maximum === 'number' && value <= schema.maximum))
    );
  return (
    schema.type === undefined &&
    (Object.hasOwn(schema, 'const') || schema.oneOf !== undefined || schema.anyOf !== undefined)
  );
}
// Pipe consumers keep the existing JSON envelope. In a terminal show the
// actual operation, without transport IDs or the policy implementation.
function terminalApproval(card: Interaction) {
  if (card.kind !== 'approval' || !record(card.request)) return;
  const { policy, input } = card.request;
  if (card.definitionId?.startsWith('mcp.')) {
    const identity = mcpApprovalIdentity(policy);
    return identity
      ? [identity.serverName, identity.toolName, identity.actionTarget].filter(Boolean).join(' · ')
      : undefined;
  }
  if (
    !record(input) ||
    !record(policy) ||
    card.request.fileEditBatch ||
    card.request.executionConfirmation ||
    card.request.approvalRequestDigest
  )
    return;
  const name = card.definitionId;
  if (
    ['shell.execute', 'shell.launch', 'shell.command'].includes(name) &&
    typeof input.command === 'string'
  ) {
    if (policy.reason === 'shell_recovery' || card.request.approvalPresentation) return;
    const facts = approvalPolicy(policy, true);
    if (facts.ambiguous) return;
    const scope = facts.nativeWindows
      ? 'Windows · 当前用户文件和网络'
      : (facts.access ?? facts.worktreeTarget ?? facts.scope);
    if (!scope) return;
    return [name, JSON.stringify(input), JSON.stringify(scope)].join(' · ');
  }
  if (
    ![
      'files.read',
      'files.view_images',
      'files.write',
      'files.edit',
      'web.search',
      'web_fetch',
      'browser.open',
      'browser.navigate',
      'computer.execute',
      'git.worktree',
    ].includes(name)
  )
    return;
  const target = ['files.read', 'files.view_images'].includes(name)
    ? (input.path ?? input.paths)
    : input;
  if (!target) return;
  return name + ' · ' + JSON.stringify(target);
}

function answer(
  interaction: Interaction,
  line: string,
): NonNullable<Interaction['answer']> | undefined {
  const text = line.trim();
  if (!text) return undefined;
  if (interaction.kind === 'approval') {
    if (text === 'deny') return { kind: 'approval', decision: 'deny' };
    const options = readApprovalOptions(interaction.request, interaction);
    const access = options.find((o) => o.access);
    const option =
      access && text === `approve ${access.access}`
        ? access
        : text === 'approve'
          ? options.find((candidate) => candidate.kind === 'once')
          : text === 'approve future' && options.length === 2
            ? options.find((o) => o.future)
            : options.find((candidate) => text === `approve ${candidate.optionId}`);
    if (option) return { kind: 'approval', decision: 'approve', optionId: option.optionId };
    return undefined;
  }
  if (interaction.kind === 'question') {
    if (!record(interaction.request) || !record(interaction.request.schema)) return undefined;
    try {
      const answers: unknown = JSON.parse(text);
      return supportsQuestion(interaction.request.schema) &&
        matchesQuestion(interaction.request.schema, answers)
        ? { kind: 'question', answers: JSON.parse(text) }
        : undefined;
    } catch {
      return undefined;
    }
  }
  if (!record(interaction.request) || Object.hasOwn(interaction.request, 'allowedModes'))
    return undefined;
  if (text === 'deny') return { kind: 'plan_review', decision: 'deny' };
  if (text === 'revise') return { kind: 'plan_review', decision: 'revise' };
  if (text.startsWith('revise ') && text.slice(7).length <= 8192)
    return { kind: 'plan_review', decision: 'revise', feedback: text.slice(7) };
  return text === 'approve' ? { kind: 'plan_review', decision: 'approve' } : undefined;
}

/** One foreground human input consumer, not an execution or Service lifecycle owner. */
export function createStdioInteractionHandler(options: StdioInteractionOptions = {}) {
  const input = options.input ?? process.stdin;
  const write =
    options.write ??
    ((text: string) => {
      process.stderr.write(text);
    });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const lines: string[] = [];
  let partial = '',
    bytes = 0,
    ended = false,
    started = false,
    busy = false;
  let wake: (() => void) | undefined;
  function finish() {
    ended = true;
    wake?.();
  }
  function receive(chunk: unknown) {
    try {
      if (!(chunk instanceof Uint8Array) && typeof chunk !== 'string') {
        finish();
        return;
      }
      const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
      for (const piece of text.split(/(?<=\n)/)) {
        partial += piece;
        bytes += new TextEncoder().encode(piece).byteLength;
        // Explicit unsupported input, never a truncated answer or an unbounded queue.
        if (bytes > 64 * 1024 || lines.length >= 16) {
          lines.length = 0;
          partial = '';
          finish();
          return;
        }
        if (partial.endsWith('\n')) {
          lines.push(partial.replace(/\r?\n$/, ''));
          partial = '';
          bytes = 0;
        }
      }
      wake?.();
    } catch {
      finish();
    }
  }
  function dispose() {
    finish();
    lines.length = 0;
    partial = '';
    if (started) {
      input.off('data', receive);
      input.off('end', finish);
      input.off('error', finish);
      input.pause();
    }
  }
  const answerInteraction: NonNullable<CLIOptions['answerInteraction']> = async (
    interaction,
    context,
  ) => {
    if (busy || (ended && !lines.length) || context.signal.aborted) return undefined;
    busy = true;
    try {
      const choices =
        interaction.kind === 'approval'
          ? readApprovalOptions(interaction.request, interaction)
          : [];
      const access = choices.find((o) => o.access);
      const summary = input.isTTY
        ? access && interaction.definitionId !== 'shell.command'
          ? JSON.stringify(access.target)
          : terminalApproval(interaction)
        : undefined;
      if (summary) write(summary + '\n');
      else
        write(
          `${JSON.stringify({ interactionId: interaction.id, originStoreId: interaction.originStoreId, sessionId: interaction.sessionId, presentationSessionId: interaction.presentationSessionId, runId: interaction.runId, executionId: interaction.executionId, attempt: interaction.attempt, revision: interaction.revision, kind: interaction.kind, request: interaction.request })}\n`,
        );
      if (context.completeAttachment)
        write(`Complete verified attachment: ${JSON.stringify(context.completeAttachment.text)}\n`);
      write(
        interaction.kind === 'approval'
          ? access
            ? `Answer approve ${access.access} (${access.presentation.label}), or deny; empty/EOF keeps waiting.\n`
            : !choices.length
              ? 'Answer deny, or leave empty to keep waiting. Approval details unavailable.\n'
              : `Answer approve (${choices.find((o) => o.kind === 'once')?.presentation.label ?? '允许一次'})${choices
                  .filter((option) => option.kind === 'scope')
                  .map((option) =>
                    option.future
                      ? `, approve future (允许后续执行) ${option.presentation.details.map((d) => JSON.stringify(d)).join(' ')}`
                      : `, approve ${option.optionId} (${JSON.stringify(option.presentation)})`,
                  )
                  .join('')}, or deny; empty/EOF keeps waiting.\n`
          : interaction.kind === 'question'
            ? 'Answer JSON matching the original schema; preserve internal choice IDs. Empty/EOF keeps waiting.\n'
            : 'Answer approve, deny, or revise <feedback>; approve this exact plan only. Tool permissions stay unchanged.\n',
      );
      if (!started) {
        if (input.readableEnded || input.destroyed) return undefined;
        started = true;
        input.on('data', receive);
        input.once('end', finish);
        input.once('error', finish);
        input.resume();
      }
      while (!lines.length && !ended && !context.signal.aborted) {
        await new Promise<void>((resolve) => {
          wake = () => resolve();
          context.signal.addEventListener('abort', wake, { once: true });
        }).finally(() => {
          if (wake) context.signal.removeEventListener('abort', wake);
          wake = undefined;
        });
      }
      if (context.signal.aborted) return undefined;
      const line = lines.shift();
      if (line === undefined) return undefined;
      return answer(interaction, line);
    } finally {
      busy = false;
    }
  };
  return { answerInteraction, dispose };
}

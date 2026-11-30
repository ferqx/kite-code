import type { Interaction } from '@kite-ai/client';

const record = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export const nativeMcpRegistrationDefinition = 'mcp.source.register';
export const nativeMcpRegistrationKind = 'mcp_source_registration';

export function nativeMcpRegistrationSubject(
  card: Interaction,
  storeId: string,
  sessionId: string,
) {
  const q = record(card.request);
  const owner = record(q.owner);
  const { name, url } = q;
  if (
    card.kind !== 'question' ||
    card.state !== 'pending' ||
    card.definitionId !== nativeMcpRegistrationDefinition ||
    card.definitionVersion !== '1' ||
    card.originStoreId !== storeId ||
    card.sessionId !== sessionId ||
    card.presentationSessionId !== sessionId ||
    !card.runId ||
    owner.storeId !== storeId ||
    owner.sessionId !== sessionId ||
    owner.runId !== card.runId ||
    owner.executionId !== card.executionId ||
    q.kind !== nativeMcpRegistrationKind ||
    q.scope !== 'workspace' ||
    typeof owner.workspaceId !== 'string' ||
    typeof q.readSetDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(q.readSetDigest) ||
    typeof name !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) ||
    typeof url !== 'string' ||
    url.length > 2048 ||
    /[\s\\?#\p{Cc}\p{Cf}]/u.test(url)
  )
    return;
  try {
    const target = new URL(url);
    if (
      target.protocol !== 'https:' ||
      target.href !== url ||
      target.username ||
      target.password ||
      !target.hostname
    )
      return;
    return { name, url, allowConnection: q.allowConnection === true };
  } catch {
    return;
  }
}

/** Presentation only. Main validates the original stored question, not this projection. */
export function nativeMcpRegistrationQuestionCopy(
  card: Interaction,
  storeId: string,
  sessionId: string,
) {
  const source = nativeMcpRegistrationSubject(card, storeId, sessionId);
  if (!source) return card;
  return {
    ...card,
    request: {
      ...record(card.request),
      title: '添加 MCP 服务',
      schema: {
        title: '添加 MCP 服务',
        description: `${source.name} · ${source.url}\n${
          source.allowConnection
            ? '仅作用于当前工作区，不会立即连接或登录。'
            : '仅添加到当前工作区，不会连接服务。'
        }`,
        type: 'object',
        additionalProperties: false,
        required: ['decision'],
        properties: {
          decision: {
            title: source.allowConnection
              ? '添加到当前工作区并允许连接？'
              : '允许添加到当前工作区？',
            oneOf: [
              { const: 'approved', title: source.allowConnection ? '添加并允许连接' : '添加' },
              { const: 'rejected', title: '拒绝' },
              { const: 'cancel', title: '取消' },
            ],
          },
        },
      },
    } as Interaction['request'],
  };
}

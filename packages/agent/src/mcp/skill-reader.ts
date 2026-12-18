import { type Client, ProtocolError } from '@modelcontextprotocol/client';
import { SkillsClient, SkillVerificationError } from '@modelcontextprotocol/client/ext/skills';
import { McpAdapterError, McpHttpPreWireError } from './errors';
import { skillManifestDigest } from './plugin-catalogue';

export type RemoteSkill = {
  uri: string;
  name: string;
  description: string;
  version: string;
  dynamic: boolean;
};
export type SkillRead = { skill: RemoteSkill; file?: string };
export type RemoteSkillFile = { uri: string; text: string; verified: boolean; resources: string[] };
export type SkillAttempt = {
  attempted: boolean;
  unconfirmed: boolean;
  assertFresh(): Promise<void>;
};

export function captureSkillReader(
  client: Client,
  options: {
    timeout: number;
    items: number;
    maximum: number;
    check(): void;
    request<T>(work: () => Promise<T>): Promise<T>;
  },
) {
  const sdk = new SkillsClient(client, { skipInvalid: true });
  if (
    client.getProtocolEra() !== 'modern' ||
    !client.getServerCapabilities()?.resources ||
    !sdk.supported
  )
    return;
  const limit = Math.min(options.items, 1024);
  const maxBytes = Math.min(options.maximum, 1024 * 1024);
  async function rpc<T>(signal: AbortSignal, attempt: SkillAttempt, send: () => Promise<T>) {
    signal.throwIfAborted();
    await attempt.assertFresh();
    signal.throwIfAborted();
    options.check();
    const previous = attempt.attempted;
    attempt.attempted = attempt.unconfirmed = true;
    try {
      const value = await send();
      attempt.unconfirmed = false;
      signal.throwIfAborted();
      options.check();
      return value;
    } catch (error) {
      if (error instanceof McpHttpPreWireError) {
        attempt.attempted = previous;
        attempt.unconfirmed = false;
      }
      if (error instanceof ProtocolError || error instanceof SkillVerificationError)
        attempt.unconfirmed = false;
      if (error instanceof SkillVerificationError)
        throw new McpAdapterError('mcp_skill_verification_failed');
      throw error;
    }
  }
  return {
    list(signal: AbortSignal, attempt: SkillAttempt) {
      return options.request(async () => {
        let count = 0,
          bytes = 0;
        const cursors = new Set<string>();
        // SkillsClient walks all pages when the first cursor is absent. Intercept only this
        // listing's public request method, preserving SDK validation across the complete list.
        const scoped = new Proxy(client, {
          get(target, key) {
            if (key !== 'request') {
              const value = Reflect.get(target, key, target);
              return typeof value === 'function' ? value.bind(target) : value;
            }
            return async (...args: Parameters<Client['request']>) => {
              const value = await rpc(signal, attempt, () => target.request(...args));
              const page = value as { skills: unknown[]; nextCursor?: string };
              bytes += Buffer.byteLength(JSON.stringify(page));
              count += page.skills.length;
              if (
                count > limit ||
                bytes > maxBytes ||
                (page.nextCursor !== undefined && (count === limit || bytes === maxBytes))
              )
                throw new McpAdapterError('mcp_catalogue_limit');
              if (page.nextCursor !== undefined) {
                if (cursors.has(page.nextCursor)) throw new McpAdapterError('mcp_cursor_repeated');
                cursors.add(page.nextCursor);
              }
              return value;
            };
          },
        });
        const { skills } = await new SkillsClient(scoped, { skipInvalid: true }).list(
          {},
          { signal, timeout: options.timeout },
        );
        return skills.map((s) => ({
          uri: s.uri,
          name: s.frontmatter.name,
          description: s.frontmatter.description,
          version: skillManifestDigest(s),
          dynamic: s.resources === 'dynamic',
        }));
      });
    },
    read({ skill, file }: SkillRead, signal: AbortSignal, attempt: SkillAttempt) {
      return options.request(async () => {
        const request = { signal, timeout: options.timeout };
        const { skill: current } = await rpc(signal, attempt, () => sdk.get(skill.uri, request));
        if (skillManifestDigest(current) !== skill.version)
          throw new McpAdapterError('mcp_plugin_skill_changed');
        const resources =
          current.resources === 'dynamic'
            ? []
            : current.resources.map((r) => r.uri).filter((uri) => uri !== current.uri);
        if (resources.length > limit || (file !== undefined && !resources.includes(file)))
          throw new McpAdapterError('mcp_skill_resource_denied');
        const content = await rpc(signal, attempt, () =>
          sdk.read(current, file, { ...request, cacheMode: 'refresh' }),
        );
        const text = file === undefined ? content.body : content.text;
        if (
          text === undefined ||
          content.bytes.byteLength > maxBytes ||
          (current.resources !== 'dynamic' && !content.verified)
        )
          throw new McpAdapterError('mcp_skill_content_unavailable');
        return {
          uri: content.uri,
          text,
          verified: content.verified,
          resources: file === undefined ? resources : [],
        };
      });
    },
  };
}

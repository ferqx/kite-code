import { isMap, parseDocument } from 'yaml';

const maximumConfigBytes = 256 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });
export const installedSkillIdPrefix = 'user-skill.';
export function validSkillSlug(value: string) {
  return (
    /^[a-z\d](?:[a-z\d-]{0,62}[a-z\d])?$/.test(value) &&
    !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|computer-use)$/.test(value)
  );
}

const display = (value: string, max: number) =>
  value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ').slice(0, max);

function skillFrontmatter(bytes: Uint8Array) {
  const body = utf8.decode(bytes);
  if (body.includes('\0')) throw Error('plugin_skill_invalid');
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(body)?.[1];
  if (front === undefined || Buffer.byteLength(front) > maximumConfigBytes)
    throw Error('plugin_skill_invalid');
  const doc = parseDocument(front, { schema: 'core', uniqueKeys: true });
  if (doc.errors.length || !isMap(doc.contents)) throw Error('plugin_skill_invalid');
  // Read literal fields from the syntax tree without expanding YAML aliases.
  return doc.contents;
}

export function portableSkillMetadata(bytes: Uint8Array, expectedName?: string) {
  const meta = skillFrontmatter(bytes);
  const name: unknown = meta.get('name');
  const description: unknown = meta.get('description');
  if (
    typeof name !== 'string' ||
    (expectedName !== undefined && expectedName !== name) ||
    name.length > 64 ||
    !/^(?!.*--)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(name) ||
    typeof description !== 'string' ||
    !description.trim() ||
    [...description.trimEnd()].length > 1024
  )
    throw Error('plugin_skill_invalid');
  return { name, description: display(description.trim(), 1024) };
}

export function portableSkillDescription(name: string, bytes: Uint8Array) {
  return portableSkillMetadata(bytes, name).description;
}
